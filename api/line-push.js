import { FieldValue } from 'firebase-admin/firestore';

const ALLOWED_ROLES = new Set(['hq', '本部', 'reception']);
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const CATEGORY_LABELS = {
  general: '一般連絡',
  schedule_change: '日程・コマ変更',
  exam_prep: '定期テスト・受験対策',
  report_reminder: '指導報告書リマインド',
};

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function validateLinePushPayload(body) {
  if (!body || typeof body !== 'object') {
    throw createHttpError(400, 'リクエストボディが不正です');
  }
  if (body.type !== 'schedule_hq_instruction') {
    throw createHttpError(400, '未対応の送信種別です');
  }

  const monthId = String(body.monthId || '').trim();
  if (!MONTH_REGEX.test(monthId)) {
    throw createHttpError(400, 'monthId は YYYY-MM 形式で指定してください');
  }

  const version = Number(body.version);
  if (!Number.isInteger(version) || version < 1) {
    throw createHttpError(400, 'version は1以上の整数を指定してください');
  }

  if (!Array.isArray(body.teacherUids) || body.teacherUids.length === 0) {
    throw createHttpError(400, 'teacherUids は1件以上の配列で指定してください');
  }
  if (body.teacherUids.length > 200) {
    throw createHttpError(400, '一度に送信できる講師数の上限（200名）を超えています');
  }

  const teacherUids = [...new Set(body.teacherUids.map((u) => String(u || '').trim()).filter(Boolean))];
  if (teacherUids.length === 0) {
    throw createHttpError(400, '有効な講師IDが含まれていません');
  }

  return { monthId, version, teacherUids };
}

function formatLineMessage(monthId, inst) {
  const category = CATEGORY_LABELS[inst.category] || '連絡';
  const urgentPrefix = inst.priority === 'urgent' ? '【至急】' : '';
  const deadlineLine = inst.deadlineAt ? `\n対応期限：${inst.deadlineAt}` : '';
  const footer = inst.acknowledgementRequired
    ? '※内容を確認のうえ、管理画面または返信にてご対応をお願いします。'
    : '※管理画面から最新スケジュールをご確認ください。';

  return `${urgentPrefix}【GRIT指導学院】${monthId} 月次スケジュール本部指示（${category}）${deadlineLine}\n\n${inst.text}\n\n${footer}`;
}

async function pushLineText(lineUserId, text) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) throw createHttpError(500, 'LINE_CHANNEL_ACCESS_TOKEN が未設定です');

  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      to: lineUserId,
      messages: [{ type: 'text', text }],
    }),
  });

  if (!res.ok) {
    const raw = await res.text();
    throw new Error(`LINE Messaging API ${res.status}: ${raw.slice(0, 300)}`);
  }
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, next);
  await Promise.all(runners);
  return results;
}

export async function handleScheduleInstructionPush(req, res, { db, actor }) {
  if (!actor?.uid || !ALLOWED_ROLES.has(actor.role)) {
    return res.status(403).json({ error: 'LINE送信を実行する権限がありません' });
  }

  try {
    const { monthId, version, teacherUids } = validateLinePushPayload(req.body);

    const scheduleSnap = await db.collection('monthlySchedules').doc(monthId).get();
    const inst = scheduleSnap.data()?.hqInstruction;
    if (!inst?.text) {
      return res.status(400).json({ error: '保存済みの本部指示が見つかりません' });
    }
    if (inst.version !== version) {
      return res.status(409).json({
        error: `指示バージョンが最新ではありません（要求: v${version} / 最新: v${inst.version}）`,
      });
    }

    const messageText = formatLineMessage(monthId, inst);

    const results = await runWithConcurrency(teacherUids, 4, async (uid) => {
      const logId = `${monthId}_${uid}_v${version}`;
      const logRef = db.collection('lineInstructionLogs').doc(logId);
      const existingLog = await logRef.get();

      if (existingLog.exists && existingLog.data()?.status === 'sent') {
        return { uid, status: 'already_sent' };
      }

      const accSnap = await db.collection('accounts').doc(uid).get();
      const acc = accSnap.data() || {};

      const isInactive = acc.employmentStatus === 'leave' || acc.employmentStatus === 'retired';
      const isOptedOut = acc.receiveHqInstructionPush === false;
      const isLinked = acc.lineLinkStatus === 'linked' && Boolean(acc.lineUserId);

      if (isInactive || isOptedOut || !isLinked) {
        await logRef.set(
          {
            month: monthId,
            teacherUid: uid,
            instructionVersion: version,
            status: 'skipped_unlinked',
            reason: isInactive ? 'inactive' : isOptedOut ? 'opted_out' : 'unlinked',
            sentBy: actor.uid,
            sentAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return { uid, status: 'skipped_unlinked' };
      }

      try {
        await pushLineText(acc.lineUserId, messageText);
        await logRef.set(
          {
            month: monthId,
            teacherUid: uid,
            lineUserId: acc.lineUserId,
            instructionVersion: version,
            status: 'sent',
            errorMessage: null,
            sentBy: actor.uid,
            sentAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return { uid, status: 'sent' };
      } catch (err) {
        const msg = String(err?.message || err);
        await logRef.set(
          {
            month: monthId,
            teacherUid: uid,
            lineUserId: acc.lineUserId,
            instructionVersion: version,
            status: 'failed',
            errorMessage: msg,
            sentBy: actor.uid,
            sentAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return { uid, status: 'failed', error: msg };
      }
    });

    return res.status(200).json({ ok: true, monthId, version, results });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message || '送信処理に失敗しました' });
  }
}

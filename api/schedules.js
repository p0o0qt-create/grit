import { FieldValue } from 'firebase-admin/firestore';

const ALLOWED_CATEGORIES = new Set([
  'general',
  'schedule_change',
  'exam_prep',
  'report_reminder',
]);
const ALLOWED_PRIORITIES = new Set(['normal', 'urgent']);
const ALLOWED_SCOPES = new Set(['all_assigned', 'selected_teachers']);
const ALLOWED_ROLES = new Set(['hq', '本部', 'reception']);
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function validateHqInstructionPayload(body) {
  if (!body || typeof body !== 'object') {
    throw createHttpError(400, 'リクエストボディが不正です');
  }

  const monthId = String(body.monthId || '').trim();
  if (!MONTH_REGEX.test(monthId)) {
    throw createHttpError(400, 'monthId は YYYY-MM 形式で指定してください');
  }

  const category = String(body.category || 'general').trim();
  if (!ALLOWED_CATEGORIES.has(category)) {
    throw createHttpError(400, '不正なカテゴリです');
  }

  const priority = String(body.priority || 'normal').trim();
  if (!ALLOWED_PRIORITIES.has(priority)) {
    throw createHttpError(400, '不正な優先度です');
  }

  const targetScope = String(body.targetScope || 'all_assigned').trim();
  if (!ALLOWED_SCOPES.has(targetScope)) {
    throw createHttpError(400, '不正な送信対象範囲です');
  }

  let deadlineAt = null;
  if (body.deadlineAt !== undefined && body.deadlineAt !== null && body.deadlineAt !== '') {
    const d = String(body.deadlineAt).trim();
    if (!DATE_REGEX.test(d)) {
      throw createHttpError(400, 'deadlineAt は YYYY-MM-DD 形式で指定してください');
    }
    deadlineAt = d;
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    throw createHttpError(400, '本部指示本文は必須です');
  }
  if (text.length > 1000) {
    throw createHttpError(400, '本部指示本文は1000文字以内で入力してください');
  }

  const acknowledgementRequired = Boolean(body.acknowledgementRequired);

  return {
    monthId,
    category,
    priority,
    targetScope,
    deadlineAt,
    acknowledgementRequired,
    text,
  };
}

export async function handleSaveHqInstruction(req, res, { db, actor }) {
  if (!actor?.uid || !ALLOWED_ROLES.has(actor.role)) {
    return res.status(403).json({ error: '本部指示を保存する権限がありません' });
  }

  try {
    const input = validateHqInstructionPayload(req.body);
    const ref = db.collection('monthlySchedules').doc(input.monthId);

    const saved = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prevVersion = snap.exists ? (snap.data()?.hqInstruction?.version ?? 0) : 0;
      const nextVersion = prevVersion + 1;

      tx.set(
        ref,
        {
          month: input.monthId,
          hqInstruction: {
            text: input.text,
            category: input.category,
            priority: input.priority,
            targetScope: input.targetScope,
            deadlineAt: input.deadlineAt,
            acknowledgementRequired: input.acknowledgementRequired,
            version: nextVersion,
            updatedBy: actor.uid,
            updatedAt: FieldValue.serverTimestamp(),
          },
        },
        { merge: true }
      );

      return { monthId: input.monthId, version: nextVersion };
    });

    return res.status(200).json({ ok: true, ...saved });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message || '保存に失敗しました' });
  }
}

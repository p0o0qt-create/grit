import {
  listDocs,
  saveDoc,
  requireAuth,
  sendJson,
  writeAuditLog,
  getClientIp,
  namesMatch,
} from './_utils.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }

  const auth = await requireAuth(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error, code: auth.code });
  }
  const user = auth.user;

  if (!['hq', 'reception', 'teacher'].includes(user.role)) {
    return sendJson(res, 403, { ok: false, error: 'LINE通知を送信する権限がありません' });
  }

  try {
    const { to, recipientAccountId, messages, meta = {}, retryKey = '' } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return sendJson(res, 400, { ok: false, error: 'messages（配列）が必要です' });
    }

    let resolvedTo = String(to || '').trim();
    let targetAccount = null;

    if (recipientAccountId) {
      const accounts = await listDocs('accounts');
      targetAccount = accounts.find((a) => String(a.id || a.loginId) === String(recipientAccountId));
      if (!targetAccount) {
        return sendJson(res, 404, { ok: false, error: '送信先アカウントが見つかりません' });
      }
      if (user.role === 'teacher') {
        const myTeacherName = user.linkedTeacherName || user.kanjiName || user.name || '';
        const isSelf = String(targetAccount.id || targetAccount.loginId) === String(user.id);
        const targetRole = String(targetAccount.role || '');
        if (!isSelf && !['student', 'parent'].includes(targetRole)) {
          return sendJson(res, 403, { ok: false, error: '講師は担当生徒・保護者以外のアカウントへLINE通知できません' });
        }
        if (!isSelf) {
          const allSchedules = await listDocs('lesson_schedules');
          const myStudentNames = new Set(
            allSchedules
              .filter(
                (s) =>
                  namesMatch(s.teacherName, myTeacherName) ||
                  namesMatch(s.defaultTeacherName, myTeacherName)
              )
              .map((s) => String(s.studentName || '').trim())
              .filter(Boolean)
          );
          const targetStuName = String(targetAccount.linkedStudentName || targetAccount.kanjiName || targetAccount.name || '').trim();
          const isMyStudent = Array.from(myStudentNames).some((sn) => namesMatch(sn, targetStuName));
          if (!isMyStudent) {
            return sendJson(res, 403, { ok: false, error: '担当外の生徒・保護者へはLINE通知できません' });
          }
        }
      }
      if (user.role === 'reception' && user.branch && user.branch !== '全支部' && user.branch !== '本部') {
        if (targetAccount.branch && targetAccount.branch !== user.branch) {
          return sendJson(res, 403, { ok: false, error: '他支部のアカウントへはLINE通知できません' });
        }
      }
      if (!resolvedTo) {
        resolvedTo = String(targetAccount.lineUserId || '').trim();
      }
    } else if (user.role !== 'hq') {
      return sendJson(res, 403, { ok: false, error: 'recipientAccountIdの指定が必要です（任意のLINE IDへの直接送信は本部権限のみ）' });
    }

    if (!resolvedTo) {
      return sendJson(res, 400, {
        ok: false,
        error: '送信先のLINEユーザーIDが未登録です（アカウント管理でLINEユーザーIDを登録してください）',
      });
    }

    const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    const logId = `line_${Date.now()}`;
    const effectiveRetryKey = retryKey ? String(retryKey).slice(0, 128) : '';

    if (!accessToken) {
      await saveDoc('notification_logs', logId, {
        to: resolvedTo,
        recipientAccountId: recipientAccountId || '',
        recipientName: targetAccount?.name || '',
        recipientRole: targetAccount?.role || '',
        messages,
        meta: { ...meta, ...(effectiveRetryKey ? { retryKey: effectiveRetryKey } : {}) },
        sentBy: user.id,
        status: 'simulated_no_token',
      });
      await writeAuditLog({
        action: 'LINE_PUSH_SIMULATED',
        actorId: user.id,
        role: user.role,
        recipientAccountId: recipientAccountId || '',
        ip: getClientIp(req),
      });
      return sendJson(res, 200, {
        ok: true,
        simulated: true,
        message: 'LINE_CHANNEL_ACCESS_TOKEN未設定のため送信ログに記録しました（本番環境で実送信されます）',
        logId,
      });
    }

    const lineHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...(effectiveRetryKey ? { 'X-Line-Retry-Key': effectiveRetryKey } : {}),
    };

    const lineRes = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: lineHeaders,
      body: JSON.stringify({ to: resolvedTo, messages }),
    });

    const responseText = await lineRes.text();
    await saveDoc('notification_logs', logId, {
      to: resolvedTo,
      recipientAccountId: recipientAccountId || '',
      recipientName: targetAccount?.name || '',
      recipientRole: targetAccount?.role || '',
      messages,
      meta: { ...meta, ...(effectiveRetryKey ? { retryKey: effectiveRetryKey } : {}) },
      sentBy: user.id,
      status: lineRes.ok ? 'sent' : 'failed',
      httpStatus: lineRes.status,
      response: responseText,
    });

    await writeAuditLog({
      action: lineRes.ok ? 'LINE_PUSH_SENT' : 'LINE_PUSH_FAILED',
      actorId: user.id,
      role: user.role,
      recipientAccountId: recipientAccountId || '',
      httpStatus: lineRes.status,
      ip: getClientIp(req),
    });

    if (!lineRes.ok) {
      return sendJson(res, 502, { ok: false, error: 'LINE Messaging APIエラー', detail: responseText });
    }

    return sendJson(res, 200, { ok: true, simulated: false, logId });
  } catch (err) {
    console.error('LINE push error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || '通知送信エラー' });
  }
}

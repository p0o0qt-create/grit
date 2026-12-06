import crypto from 'node:crypto';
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

  // Restrict direct push API to operational roles (hq / reception / teacher)
  const auth = await requireAuth(req, ['hq', 'reception', 'teacher']);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error, code: auth.code });
  }

  try {
    const { to, recipientAccountId, messages, meta = {} } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 5) {
      return sendJson(res, 400, { ok: false, error: 'messagesは1〜5件の配列で指定してください' });
    }

    const validMsg = messages.every(
      (m) => m && m.type === 'text' && typeof m.text === 'string' && m.text.trim().length > 0 && m.text.length <= 2000
    );
    if (!validMsg) {
      return sendJson(res, 400, { ok: false, error: '送信メッセージは有効なテキスト（2000文字以内）である必要があります' });
    }

    const accounts = await listDocs('accounts');
    let targetAccount = null;

    if (recipientAccountId) {
      targetAccount = accounts.find(
        (a) => String(a.id || a.loginId) === String(recipientAccountId).trim()
      );
      if (!targetAccount) {
        return sendJson(res, 404, { ok: false, error: '指定された送信先アカウントが見つかりません' });
      }
    } else if (to) {
      const cleanTo = String(to).trim();
      targetAccount = accounts.find((a) => String(a.lineUserId || '').trim() === cleanTo);
      if (!targetAccount) {
        return sendJson(res, 403, {
          ok: false,
          error: 'システムに登録されていない任意のLINE送信先への直接送信は許可されていません',
        });
      }
    } else {
      return sendJson(res, 400, { ok: false, error: '送信先アカウント(recipientAccountId)または登録済み送信先(to)が必要です' });
    }

    if (targetAccount.status === '無効') {
      return sendJson(res, 403, { ok: false, error: '無効化されたアカウントには通知送信できません' });
    }

    // Teacher can only message linked students/parents or self (ID match first, then name fallback)
    if (auth.user.role === 'teacher') {
      const senderTeacherIds = new Set(
        [auth.user.linkedTeacherId, auth.user.id, auth.user.loginId]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      const targetTeacherIds = new Set(
        [targetAccount.linkedTeacherId, targetAccount.id, targetAccount.loginId]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      const idMatched = [...senderTeacherIds].some((tid) => targetTeacherIds.has(tid));
      const hasExplicitTargetTeacherId = Boolean(String(targetAccount.linkedTeacherId || '').trim());
      const nameMatched =
        !hasExplicitTargetTeacherId &&
        ['student', 'parent'].includes(targetAccount.role) &&
        namesMatch(targetAccount.linkedTeacherName, auth.user.linkedTeacherName || auth.user.name);
      const allowed =
        String(targetAccount.id) === String(auth.user.id) ||
        idMatched ||
        nameMatched;
      if (!allowed) {
        await writeAuditLog({
          action: 'LINE_PUSH_FORBIDDEN',
          actorId: auth.user.id,
          targetAccountId: targetAccount.id,
          ip: getClientIp(req),
        });
        return sendJson(res, 403, { ok: false, error: '担当外のアカウントへLINE通知を送信する権限がありません' });
      }
    }

    // Reception can only message accounts in their branch (unless explicit all-branch)
   if (auth.user.role === 'reception') {
     const senderBr = String(auth.user.branch || '').trim();
     const hasAllBr = Boolean(auth.user.allBranchesAccess) || senderBr === '全支部' || senderBr === '本部';
     const targetBr = String(targetAccount.branch || '').trim();
     if (!hasAllBr && (!senderBr || !targetBr || targetBr !== senderBr)) {
       return sendJson(res, 403, { ok: false, error: '他支部のアカウントへLINE通知を送信する権限がありません' });
     }
    }

    const resolvedTo = String(targetAccount.lineUserId || '').trim();
    const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    const logId = `line_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    if (!resolvedTo) {
      await saveDoc('notification_logs', logId, {
        to: '',
        recipientAccountId: targetAccount.id,
        recipientName: targetAccount.name,
        recipientRole: targetAccount.role,
        messages,
        meta,
        sentBy: auth.user.id,
        status: 'skipped_no_line_id',
      });
      return sendJson(res, 200, {
        ok: true,
        skipped: true,
        logId,
        message: '送信先アカウントにLINE User IDが未登録のためログのみ記録しました',
      });
    }

    if (!accessToken) {
      await saveDoc('notification_logs', logId, {
        to: resolvedTo,
        recipientAccountId: targetAccount.id,
        recipientName: targetAccount.name,
        recipientRole: targetAccount.role,
        messages,
        meta,
        sentBy: auth.user.id,
        status: 'simulated_no_token',
      });
      return sendJson(res, 200, {
        ok: true,
        simulated: true,
        logId,
        message: 'LINE_CHANNEL_ACCESS_TOKEN未設定のため送信ログのみ記録しました',
      });
    }

    const lineRes = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ to: resolvedTo, messages }),
    });

    const bodyText = await lineRes.text();
    await saveDoc('notification_logs', logId, {
      to: resolvedTo,
      recipientAccountId: targetAccount.id,
      recipientName: targetAccount.name,
      recipientRole: targetAccount.role,
      messages,
      meta,
      sentBy: auth.user.id,
      status: lineRes.ok ? 'sent' : 'failed',
      httpStatus: lineRes.status,
      response: bodyText,
    });

    await writeAuditLog({
      action: 'LINE_PUSH_EXECUTED',
      actorId: auth.user.id,
      actorRole: auth.user.role,
      recipientAccountId: targetAccount.id,
      status: lineRes.ok ? 'sent' : 'failed',
      logId,
      ip: getClientIp(req),
    });

    if (!lineRes.ok) {
      return sendJson(res, 502, { ok: false, error: `LINE APIエラー: ${bodyText}`, logId });
    }

    return sendJson(res, 200, { ok: true, logId });
  } catch (err) {
    console.error('LINE push error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'LINE通知送信に失敗しました' });
  }
}

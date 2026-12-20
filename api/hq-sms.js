import crypto from 'node:crypto';
import {
  getDocById, saveDoc, signSessionToken, sendJson, writeAuditLog,
  getClientIp, checkLoginRateLimit, recordLoginFailure, clearLoginFailures,
  claimLineIdentity, runFirestoreTransaction,
} from './_utils.js';
import { verifyLineIdToken } from '../lib/line-auth.js';
import { maskPhone, verifyHqSmsCode, verifyHqSmsChallenge } from '../lib/hq-sms.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  try {
    const { challengeToken, code, lineIdToken } = req.body || {};
    const challenge = verifyHqSmsChallenge(challengeToken);
    if (!challenge) return sendJson(res, 401, { ok: false, error: 'SMS認証の有効期限が切れました。パスワードから再度ログインしてください。' });

    const lineIdentity = await verifyLineIdToken(lineIdToken);
    if (!lineIdentity.ok || lineIdentity.lineUserId !== challenge.lineUserId) {
      return sendJson(res, 401, { ok: false, error: 'LINE本人認証を確認できません。LINEログインからやり直してください。' });
    }

    const account = await getDocById('accounts', challenge.accountId);
    if (!account || account.role !== 'hq' || account.status === '無効' || account.status === '承認待ち') {
      return sendJson(res, 403, { ok: false, error: '本部アカウントが無効です。管理者へお問い合わせください。' });
    }
    const phone = String(account.phoneNumber || '').replace(/[\s()-]/g, '');
    const phoneHash = crypto.createHash('sha256').update(phone).digest('hex');
    if (!phone || phoneHash !== challenge.phoneHash) {
      return sendJson(res, 409, { ok: false, error: '登録済み携帯電話番号が変更されています。最初からログインしてください。' });
    }

    const rateKey = `hq-sms:${account.id}`;
    const rate = await checkLoginRateLimit(rateKey);
    if (rate.locked) return sendJson(res, 429, { ok: false, error: `認証試行回数が上限に達しました。${rate.remainingSec || 0}秒後に再試行してください。` });

    const sms = await verifyHqSmsCode(phone, code);
    if (!sms.ok) {
      await recordLoginFailure(rateKey, 5);
      return sendJson(res, sms.code === 'SMS_NOT_CONFIGURED' ? 503 : 401, {
        ok: false,
        error: sms.code === 'SMS_NOT_CONFIGURED' ? 'SMS認証サービスが設定されていません。管理者へお問い合わせください。' : 'SMS確認コードが正しくありません。',
      });
    }

    const challengeId = crypto.createHash('sha256').update(challenge.nonce).digest('hex');
    const consumed = await runFirestoreTransaction(async (tx, db) => {
      if (db && tx) {
        const ref = db.collection('hq_sms_challenges').doc(challengeId);
        const snap = await tx.get(ref);
        const challengeDoc = snap.exists ? snap.data() : null;
        if (!challengeDoc || challengeDoc.usedAt || challengeDoc.accountId !== challenge.accountId || (!Number.isFinite(Date.parse(challengeDoc.expiresAt || '')) || Date.parse(challengeDoc.expiresAt || '') < Date.now())) return false;
        tx.set(ref, { usedAt: new Date().toISOString() }, { merge: true });
        return true;
      }
      const doc = await getDocById('hq_sms_challenges', challengeId);
      if (!doc || doc.usedAt || doc.accountId !== challenge.accountId || (!Number.isFinite(Date.parse(doc.expiresAt || '')) || Date.parse(doc.expiresAt || '') < Date.now())) return false;
      await saveDoc('hq_sms_challenges', challengeId, { usedAt: new Date().toISOString() });
      return true;
    });
    if (!consumed) return sendJson(res, 409, { ok: false, error: 'このSMS認証は既に使用されています。再度ログインしてください。' });

    const lineClaim = await claimLineIdentity(account.id || account.loginId, lineIdentity.lineUserId);
    if (!lineClaim.ok) return sendJson(res, 403, { ok: false, error: lineClaim.reason === 'line_already_linked' ? 'このLINEアカウントは別のGRITアカウントに連携済みです' : 'このGRITアカウントとLINEアカウントを連携できません。' });
    const updated = await saveDoc('accounts', account.id, { lastLoginAt: new Date().toISOString(), lastHqSmsVerifiedAt: new Date().toISOString() });
    await clearLoginFailures(rateKey);
    await writeAuditLog({ action: 'HQ_LOGIN_SMS_VERIFIED', accountId: updated.id, loginId: updated.loginId || updated.id, ip: getClientIp(req) });

    const mustChangePassword = Boolean(updated.mustChangePassword);
    const token = signSessionToken({
      id: updated.id, loginId: updated.loginId || updated.id, name: updated.name,
      kanjiName: updated.kanjiName || '', role: 'hq', branch: updated.branch || '',
      lineFriendRegistered: Boolean(updated.lineFriendRegistered ?? false),
      linkedStudentId: updated.linkedStudentId || '',
      linkedStudentIds: Array.isArray(updated.linkedStudentIds) ? updated.linkedStudentIds : [],
      linkedTeacherId: updated.linkedTeacherId || '', linkedStudentName: updated.linkedStudentName || '',
      linkedTeacherName: updated.linkedTeacherName || '', mustChangePassword,
      hqSmsVerified: true,
    });
    const { password: _p, passwordHash: _ph, phoneNumber: _phone, ...safeAccount } = updated;
    return sendJson(res, 200, { ok: true, token, mustChangePassword, account: { ...safeAccount, phoneNumberMasked: maskPhone(phone), mustChangePassword } });
  } catch (err) {
    console.error('HQ SMS verification error:', err);
    return sendJson(res, 500, { ok: false, error: 'SMS認証処理に失敗しました。時間をおいて再試行してください。' });
  }
}

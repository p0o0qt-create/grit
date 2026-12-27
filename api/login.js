import crypto from 'node:crypto';
import {
  getDocById,
  listDocs,
  saveDoc,
  verifyPassword,
  hashPassword,
  validatePasswordStrength,
  signSessionToken,
  isFirestoreEnabled,
  isProductionEnv,
  sendJson,
  getRateLimitKey,
  getIpRateLimitKey,
  checkLoginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
  writeAuditLog,
  getClientIp,
  claimLineIdentity,
} from './_utils.js';
import { verifyLineIdToken } from '../lib/line-auth.js';
import { createHqSmsChallenge, maskPhone, normalizeE164Phone, sendHqSmsCode } from '../lib/hq-sms.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }

  try {
    const { loginId, password, lineIdToken, newPassword } = req.body || {};
    const lineIdentity = await verifyLineIdToken(lineIdToken);
    if (!lineIdentity.ok) {
      return sendJson(res, lineIdentity.code === 'LINE_NOT_CONFIGURED' ? 503 : 401, { ok: false, error: lineIdentity.error, code: lineIdentity.code });
    }
    const ipRateKey = getIpRateLimitKey(req);
    const rateKey = getRateLimitKey(req, loginId || lineIdentity.lineUserId);

    const ipStatus = await checkLoginRateLimit(ipRateKey);
    const acctStatus = await checkLoginRateLimit(rateKey);
    if (ipStatus.locked || acctStatus.locked) {
      const rem = Math.max(ipStatus.remainingSec || 0, acctStatus.remainingSec || 0);
      await writeAuditLog({
        action: 'LOGIN_RATE_LIMITED',
        loginId: String(loginId || ''),
        ip: getClientIp(req),
        remainingSec: rem,
      });
      return sendJson(res, 429, {
        ok: false,
        error: `ログイン試行回数が上限に達しました。${rem}秒後に再試行してください。`,
      });
    }

    // Bootstrap initial HQ admin ONLY when explicitly enabled via ALLOW_BOOTSTRAP_ADMIN=true
    const existingAccounts = await listDocs('accounts');
    if (existingAccounts.length === 0 && process.env.ALLOW_BOOTSTRAP_ADMIN === 'true') {
      const bootstrapPassword =
        String(process.env.INITIAL_ADMIN_PASSWORD || '').trim() ||
        crypto.randomBytes(12).toString('base64url');
      await saveDoc('accounts', 'admin', {
        loginId: 'admin',
        name: 'GRIT本部管理者',
        role: 'hq',
        branch: '本部',
        passwordHash: hashPassword(bootstrapPassword),
        mustChangePassword: true,
        status: '有効',
        phoneNumber: normalizeE164Phone(process.env.INITIAL_ADMIN_PHONE || ''),
        bootstrappedAt: new Date().toISOString(),
      });
      console.warn(
        '[BOOTSTRAP] Initial admin account created (mustChangePassword=true). Check INITIAL_ADMIN_PASSWORD or reset via secure admin flow.'
      );
    }

    let account = null;
    if (loginId) {
      const cleanId = String(loginId).trim();
      account = await getDocById('accounts', cleanId);
      if (!account) {
        const matched = await listDocs('accounts', { loginId: cleanId });
        account = matched[0] || null;
      }
    }

    if (!account) {
      await recordLoginFailure(rateKey, 5);
      await recordLoginFailure(ipRateKey, 25);
      await writeAuditLog({
        action: 'LOGIN_FAILED_UNKNOWN_USER',
        loginId: String(loginId || ''),
        ip: getClientIp(req),
      });
      return sendJson(res, 401, {
        ok: false,
        error: 'IDまたはパスワードが正しくありません',
        storage: isFirestoreEnabled() ? 'firestore' : 'memory',
      });
    }

    if (account.status === '承認待ち') {
      await writeAuditLog({
        action: 'LOGIN_BLOCKED_PENDING',
        accountId: account.id,
        ip: getClientIp(req),
      });
      return sendJson(res, 403, {
        ok: false,
        error: '現在、本部との相互確認待ちです。相互確認完了後にログイン可能となります。',
      });
    }
    if (account.status === '無効') {
      await writeAuditLog({
        action: 'LOGIN_BLOCKED_DISABLED',
        accountId: account.id,
        ip: getClientIp(req),
      });
      return sendJson(res, 403, {
        ok: false,
        error: 'このアカウントは無効化されています。本部へお問い合わせください。',
      });
    }

    if (!password) {
      await recordLoginFailure(rateKey, 5);
      await recordLoginFailure(ipRateKey, 25);
      return sendJson(res, 401, {
        ok: false,
        error: 'IDまたはパスワードが正しくありません',
      });
    }

    const valid = verifyPassword(password, account.passwordHash);
    if (!valid) {
      await recordLoginFailure(rateKey, 5);
      await recordLoginFailure(ipRateKey, 25);
      await writeAuditLog({
        action: 'LOGIN_FAILED_BAD_PASSWORD',
        accountId: account.id,
        loginId: account.loginId || account.id,
        ip: getClientIp(req),
      });
      return sendJson(res, 401, {
        ok: false,
        error: 'IDまたはパスワードが正しくありません',
      });
    }

    // HQ accounts must complete a separate SMS factor before a session is issued.
    if (account.role === 'hq') {
      const phone = normalizeE164Phone(account.phoneNumber || '');
      if (!phone) {
        await writeAuditLog({ action: 'HQ_LOGIN_BLOCKED_NO_PHONE', accountId: account.id, ip: getClientIp(req) });
        return sendJson(res, 403, { ok: false, error: '本部IDに携帯電話番号が登録されていません。本部管理者に電話番号の登録を依頼してください。' });
      }
      const smsSendRateKey = `hq-sms-send:${account.id || account.loginId}`;
      const smsSendRate = await checkLoginRateLimit(smsSendRateKey);
      if (smsSendRate.locked) {
        return sendJson(res, 429, { ok: false, error: `SMS送信回数が上限に達しました。${smsSendRate.remainingSec || 0}秒後に再試行してください。` });
      }
      await recordLoginFailure(smsSendRateKey, 5);
      const smsResult = await sendHqSmsCode(phone);
      if (!smsResult.ok) {
        return sendJson(res, smsResult.code === 'SMS_NOT_CONFIGURED' ? 503 : 502, {
          ok: false,
          error: smsResult.code === 'SMS_NOT_CONFIGURED' ? 'SMS認証サービスが未設定です。管理者へお問い合わせください。' : 'SMSを送信できませんでした。時間をおいて再試行してください。',
        });
      }
      const challenge = createHqSmsChallenge({ accountId: account.id || account.loginId, phone, lineUserId: lineIdentity.lineUserId });
      const challengeId = crypto.createHash('sha256').update(challenge.payload.nonce).digest('hex');
      await saveDoc('hq_sms_challenges', challengeId, {
        accountId: account.id || account.loginId,
        expiresAt: new Date(challenge.payload.exp * 1000).toISOString(),
        usedAt: null,
      });
      await clearLoginFailures(rateKey);
      await writeAuditLog({ action: 'HQ_LOGIN_SMS_SENT', accountId: account.id, ip: getClientIp(req) });
      return sendJson(res, 200, {
        ok: true,
        requiresSmsVerification: true,
        challengeToken: challenge.token,
        maskedPhone: maskPhone(phone),
        message: `登録済み携帯電話番号 ${maskPhone(phone)} に確認コードを送信しました。`,
      });
    }

    const lineClaim = await claimLineIdentity(account.id || account.loginId, lineIdentity.lineUserId);
    if (!lineClaim.ok) {
      await writeAuditLog({ action: 'LOGIN_LINE_IDENTITY_REJECTED', accountId: account.id || account.loginId, reason: lineClaim.reason, ip: getClientIp(req) });
      return sendJson(res, 403, { ok: false, error: lineClaim.reason === 'line_already_linked' ? 'このLINEアカウントは別のGRITアカウントに連携済みです' : 'このGRITアカウントとLINEアカウントを連携できません。本部へお問い合わせください。' });
    }
    account = lineClaim.account;
    await clearLoginFailures(rateKey);

    let mustChangePassword = Boolean(account.mustChangePassword);
    const patch = {
      lastLoginAt: new Date().toISOString(),
    };

    if (mustChangePassword && newPassword) {
      const pwCheck = validatePasswordStrength(newPassword);
      if (!pwCheck.ok) {
        return sendJson(res, 400, { ok: false, error: pwCheck.error });
      }
      if (String(newPassword) === String(password)) {
        return sendJson(res, 400, {
          ok: false,
          error: '現在のパスワードとは異なる新しいパスワードを設定してください',
        });
      }
      patch.passwordHash = hashPassword(String(newPassword));
      patch.mustChangePassword = false;
      patch.passwordChangedAt = new Date().toISOString();
      mustChangePassword = false;
    }

    const updated = await saveDoc('accounts', account.id, patch);

    await writeAuditLog({
      action: 'LOGIN_SUCCESS',
      accountId: updated.id,
      loginId: updated.loginId || updated.id,
      role: updated.role || 'student',
      mustChangePassword,
      ip: getClientIp(req),
    });

    const token = signSessionToken({
      id: updated.id,
      loginId: updated.loginId || updated.id,
      name: updated.name,
      kanjiName: updated.kanjiName || '',
      role: updated.role || 'student',
      branch: updated.branch || '',
      lineFriendRegistered: Boolean(updated.lineFriendRegistered ?? true),
      linkedStudentId: updated.linkedStudentId || (Array.isArray(updated.linkedStudentIds) ? updated.linkedStudentIds[0] || '' : ''),
     linkedStudentIds: Array.isArray(updated.linkedStudentIds) ? updated.linkedStudentIds : [],
     linkedTeacherId: updated.linkedTeacherId || '',
      linkedStudentName: updated.linkedStudentName || '',
      linkedTeacherName: updated.linkedTeacherName || '',
      mustChangePassword,
    });

    const { password: _p, passwordHash: _ph, ...safeAccount } = updated;
    return sendJson(res, 200, {
      ok: true,
      token,
      mustChangePassword,
      storage: isFirestoreEnabled() ? 'firestore' : isProductionEnv() ? 'error' : 'memory',
      account: { ...safeAccount, mustChangePassword },
    });
  } catch (err) {
    console.error('Login error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'ログイン処理でエラーが発生しました' });
  }
}

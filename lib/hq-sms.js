import crypto from 'node:crypto';

export function normalizeE164Phone(value) {
  const raw = String(value || '').trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0));
  const phone = raw.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(phone)) return phone;
  // Japanese domestic mobile numbers (070/080/090) -> E.164 (+81, drop leading 0).
  if (/^0[789]0\d{8}$/.test(phone)) return `+81${phone.slice(1)}`;
  return '';
}

export function maskPhone(phone) {
  const value = String(phone || '');
  return value.length >= 7 ? `${value.slice(0, 4)}${'*'.repeat(Math.max(3, value.length - 7))}${value.slice(-3)}` : '登録番号';
}

function twilioConfig(env = process.env) {
  const accountSid = String(env.TWILIO_ACCOUNT_SID || '').trim();
  const authToken = String(env.TWILIO_AUTH_TOKEN || '').trim();
  const serviceSid = String(env.TWILIO_VERIFY_SERVICE_SID || '').trim();
  return accountSid && authToken && serviceSid ? { accountSid, authToken, serviceSid } : null;
}

async function twilioRequest(path, body, { env = process.env, fetchImpl = fetch } = {}) {
  const cfg = twilioConfig(env);
  if (!cfg) return { ok: false, code: 'SMS_NOT_CONFIGURED' };
  const auth = Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64');
  try {
    const response = await fetchImpl(`https://verify.twilio.com/v2/Services/${cfg.serviceSid}${path}`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, code: 'SMS_PROVIDER_ERROR', providerCode: data.code || null };
    return { ok: true, data };
  } catch {
    return { ok: false, code: 'SMS_PROVIDER_UNAVAILABLE' };
  }
}

export async function sendHqSmsCode(phone, options = {}) {
  const normalized = normalizeE164Phone(phone);
  if (!normalized) return { ok: false, code: 'PHONE_INVALID' };
  const result = await twilioRequest('/Verifications', { To: normalized, Channel: 'sms' }, options);
  return result.ok ? { ok: true } : result;
}

export async function verifyHqSmsCode(phone, code, options = {}) {
  const normalized = normalizeE164Phone(phone);
  const cleanCode = String(code || '').replace(/\s/g, '');
  if (!normalized || !/^\d{4,10}$/.test(cleanCode)) return { ok: false, code: 'SMS_CODE_INVALID' };
  const result = await twilioRequest('/VerificationCheck', { To: normalized, Code: cleanCode }, options);
  if (!result.ok) return result;
  return result.data.status === 'approved' ? { ok: true } : { ok: false, code: 'SMS_CODE_NOT_APPROVED' };
}

function getSecret(env = process.env) {
  const secret = String(env.SESSION_SECRET || '').trim();
  if (secret.length >= 16) return secret;
  if (env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production') throw new Error('SESSION_SECRET is not configured');
  return 'grit-local-dev-secret-do-not-use-in-prod';
}

export function createHqSmsChallenge({ accountId, phone, lineUserId }, { env = process.env, now = Date.now } = {}) {
  const payload = {
    purpose: 'hq_sms_login',
    accountId: String(accountId),
    phoneHash: crypto.createHash('sha256').update(String(phone)).digest('hex'),
    lineUserId: String(lineUserId),
    nonce: crypto.randomBytes(18).toString('base64url'),
    exp: Math.floor(now() / 1000) + 5 * 60,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', getSecret(env)).update(encoded).digest('base64url');
  return { token: `${encoded}.${signature}`, payload };
}

export function verifyHqSmsChallenge(token, { env = process.env, now = Date.now } = {}) {
  const [encoded, signature, extra] = String(token || '').split('.');
  if (!encoded || !signature || extra) return null;
  const expected = crypto.createHmac('sha256', getSecret(env)).update(encoded).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.purpose !== 'hq_sms_login' || !payload.accountId || !payload.phoneHash || !payload.lineUserId || !payload.nonce || Number(payload.exp) < Math.floor(now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

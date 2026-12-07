import crypto from 'node:crypto';

// Password policy & hashing (scrypt only; plaintext authentication is removed)
export const MIN_PASSWORD_LENGTH = 10;

export function validatePasswordStrength(password) {
  const pw = String(password || '');
  if (pw.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `パスワードは${MIN_PASSWORD_LENGTH}文字以上で設定してください`,
    };
  }
  return { ok: true };
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const pw = String(password || '');
  if (!pw) {
    throw new Error('パスワードが指定されていません');
  }
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedValue) {
  if (!storedValue || typeof storedValue !== 'string') return false;
  if (!storedValue.includes(':')) {
    return false;
  }
  const [salt, key] = storedValue.split(':');
  if (!salt || !key) return false;
  try {
    const keyBuf = Buffer.from(key, 'hex');
    const derivedBuf = crypto.scryptSync(String(password ?? ''), salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}


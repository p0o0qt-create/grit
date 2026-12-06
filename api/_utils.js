import { normalizeNameKey } from '../lib/name-utils.js';
export { normalizeNameKey } from '../lib/name-utils.js';
import crypto from 'node:crypto';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

function parseServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (parsed.private_key) {
      parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    }
    return parsed;
  }
  if (
    process.env.FIREBASE_PROJECT_ID &&
    process.env.FIREBASE_CLIENT_EMAIL &&
    process.env.FIREBASE_PRIVATE_KEY
  ) {
    return {
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    };
  }
  return null;
}

export function getFirestoreDb() {
  const sa = parseServiceAccount();
  if (!sa) return null;
  if (!getApps().length) {
    initializeApp({ credential: cert(sa) });
  }
  return getFirestore();
}

export function isFirestoreEnabled() {
  return Boolean(parseServiceAccount());
}

export function isProductionEnv() {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
}

export function allowMemoryFallbackInProd() {
  return process.env.ALLOW_MEMORY_FALLBACK_IN_PROD === 'true';
}

function getMemoryStore(collectionName) {
  if (!globalThis.__GRIT_DB_STORE__) {
    globalThis.__GRIT_DB_STORE__ = new Map();
  }
  if (!globalThis.__GRIT_DB_STORE__.has(collectionName)) {
    globalThis.__GRIT_DB_STORE__.set(collectionName, new Map());
  }
  return globalThis.__GRIT_DB_STORE__.get(collectionName);
}

function getReadCache() {
  if (!globalThis.__GRIT_READ_CACHE__) {
    globalThis.__GRIT_READ_CACHE__ = new Map();
  }
  return globalThis.__GRIT_READ_CACHE__;
}

function invalidateCollectionCache(collectionName) {
  const cache = getReadCache();
  for (const key of cache.keys()) {
    if (key === collectionName || key.startsWith(`${collectionName}::`)) {
      cache.delete(key);
    }
  }
}

export function isQuotaExceededError(err) {
  const msg = String(err?.message || err || '');
  return err?.code === 8 || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Quota exceeded');
}

function shouldUseMemoryFallback(err = null) {
  if (!isFirestoreEnabled()) {
    if (isProductionEnv() && !allowMemoryFallbackInProd()) {
      throw new Error('本番環境でFirestoreが未設定のため処理を停止しました（FIREBASE_SERVICE_ACCOUNT_JSON 等を設定してください）');
    }
    return true;
  }
  if (err && isQuotaExceededError(err)) {
    if (isProductionEnv() && !allowMemoryFallbackInProd()) {
      throw new Error('本番環境でFirestoreクォータ超過が発生したため処理を停止しました');
    }
    return true;
  }
  return false;
}

export async function getDocById(collectionName, docId) {
  if (!docId) return null;
  const id = String(docId);
  const db = getFirestoreDb();
  if (db) {
    try {
      const snap = await db.collection(collectionName).doc(id).get();
      return snap.exists ? { id: snap.id, ...snap.data() } : null;
    } catch (err) {
      if (shouldUseMemoryFallback(err)) {
        return getMemoryStore(collectionName).get(id) || null;
      }
      throw err;
    }
  }
  shouldUseMemoryFallback(null);
  return getMemoryStore(collectionName).get(id) || null;
}

export async function listDocs(collectionName, filters = {}, { cacheTtlMs = 15000 } = {}) {
  const db = getFirestoreDb();
  const ttl = isProductionEnv() ? Math.min(cacheTtlMs, 15000) : cacheTtlMs;
  if (db) {
    const cacheKey = `${collectionName}::${JSON.stringify(filters)}`;
    const cache = getReadCache();
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    try {
      let ref = db.collection(collectionName);
      for (const [k, v] of Object.entries(filters)) {
        if (v !== undefined && v !== null && v !== '') {
          ref = ref.where(k, '==', v);
        }
      }
      const snap = await ref.get();
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (ttl > 0) {
        cache.set(cacheKey, { data: rows, expiresAt: Date.now() + ttl });
      }
      if (!isProductionEnv() || allowMemoryFallbackInProd()) {
        const mem = getMemoryStore(collectionName);
        for (const r of rows) {
          mem.set(String(r.id), r);
        }
      }
      return rows;
    } catch (err) {
      if (shouldUseMemoryFallback(err)) {
        const allMem = Array.from(getMemoryStore(collectionName).values());
        return allMem.filter((item) =>
          Object.entries(filters).every(([k, v]) => v === undefined || v === null || v === '' || item[k] === v)
        );
      }
      throw err;
    }
  }
  shouldUseMemoryFallback(null);
  const all = Array.from(getMemoryStore(collectionName).values());
  return all.filter((item) =>
    Object.entries(filters).every(([k, v]) => v === undefined || v === null || v === '' || item[k] === v)
  );
}

export async function saveDoc(collectionName, docId, data) {
  const id = String(docId);
  const now = new Date().toISOString();
  invalidateCollectionCache(collectionName);
  const db = getFirestoreDb();
  if (db) {
    try {
      const ref = db.collection(collectionName).doc(id);
      const payload = { ...data, id, updatedAt: now };
      await ref.set(payload, { merge: true });
      const snap = await ref.get();
      const merged = snap.exists ? { id: snap.id, ...snap.data() } : payload;
      if (!isProductionEnv() || allowMemoryFallbackInProd()) {
        getMemoryStore(collectionName).set(id, merged);
      }
      return merged;
    } catch (err) {
      if (shouldUseMemoryFallback(err)) {
        const store = getMemoryStore(collectionName);
        const prevMem = store.get(id) || { createdAt: now };
        const nextMem = { ...prevMem, ...data, id, updatedAt: now, _quotaFallback: true };
        store.set(id, nextMem);
        return nextMem;
      }
      throw err;
    }
  }
  shouldUseMemoryFallback(null);
  const store = getMemoryStore(collectionName);
  const prevMem = store.get(id) || { createdAt: now };
  const nextMem = { ...prevMem, ...data, id, updatedAt: now };
  store.set(id, nextMem);
  return nextMem;
}

export async function batchSaveDocs(collectionName, items, idField = 'id') {
  const now = new Date().toISOString();
  invalidateCollectionCache(collectionName);
  const db = getFirestoreDb();
  if (db) {
    const chunkSize = 200;
    for (let i = 0; i < items.length; i += chunkSize) {
      const batch = db.batch();
      const slice = items.slice(i, i + chunkSize);
      for (const item of slice) {
        const id = String(item[idField] || crypto.randomUUID());
        const ref = db.collection(collectionName).doc(id);
        batch.set(ref, { ...item, [idField]: id, updatedAt: now }, { merge: true });
      }
      await batch.commit();
      if (i + chunkSize < items.length) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    if (!isProductionEnv() || allowMemoryFallbackInProd()) {
      const store = getMemoryStore(collectionName);
      for (const item of items) {
        const id = String(item[idField] || crypto.randomUUID());
        store.set(id, { ...(store.get(id) || { createdAt: now }), ...item, [idField]: id, updatedAt: now });
      }
    }
    return items.length;
  }
  shouldUseMemoryFallback(null);
  const store = getMemoryStore(collectionName);
  for (const item of items) {
    const id = String(item[idField] || crypto.randomUUID());
    const prev = store.get(id) || { createdAt: now };
    store.set(id, { ...prev, ...item, [idField]: id, updatedAt: now });
  }
  return items.length;
}

export async function runFirestoreTransaction(fn) {
  const db = getFirestoreDb();
  if (db) {
    const res = await db.runTransaction(async (tx) => fn(tx, db));
    return res;
  }
  shouldUseMemoryFallback(null);
  return fn(null, null);
}

export async function deleteDocById(collectionName, docId) {
  const id = String(docId);
  invalidateCollectionCache(collectionName);
  const db = getFirestoreDb();
  if (db) {
    try {
      await db.collection(collectionName).doc(id).delete();
    } catch (err) {
      if (!shouldUseMemoryFallback(err)) throw err;
    }
  } else {
    shouldUseMemoryFallback(null);
  }
  return getMemoryStore(collectionName).delete(id);
}

export async function writeAuditLog(entry, { throwOnError = false } = {}) {
  try {
    const logId = `audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const record = {
      id: logId,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    const db = getFirestoreDb();
    if (db) {
      await db.collection('audit_logs').doc(logId).set(record);
      invalidateCollectionCache('audit_logs');
    } else if (!isProductionEnv() || allowMemoryFallbackInProd()) {
      getMemoryStore('audit_logs').set(logId, record);
    } else if (throwOnError) {
      throw new Error('監査ログの保存先（Firestore）が利用できません');
    }
    return record;
  } catch (err) {
    console.error('Audit log write failed:', err?.message || err);
    if (throwOnError) throw err;
    return null;
  }
}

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

export function getSessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (secret && String(secret).trim().length >= 16) {
    return String(secret).trim();
  }
  if (isProductionEnv()) {
    throw new Error('本番環境で安全なSESSION_SECRET（16文字以上）が設定されていません');
  }
  return 'grit-local-dev-secret-do-not-use-in-prod';
}

export function signSessionToken(payloadObj) {
  const secret = getSessionSecret();
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const body = Buffer.from(
    JSON.stringify({
      ...payloadObj,
      jti: crypto.randomBytes(12).toString('hex'),
      iat: nowSec,
      exp: nowSec + 60 * 60 * 8, // 8 hours
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  let secret;
  try {
    secret = getSessionSecret();
  } catch {
    return null;
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) return null;
  return parsed;
}

export async function revokeUserSessions(userId, reason = 'account_state_changed') {
  const uid = String(userId || '').trim();
  if (!uid) return;
  const revokedAt = new Date().toISOString();
  const doc = { userId: uid, revokedAt, revokedAtMs: Date.now(), reason };
  const db = getFirestoreDb();
  if (db) {
    // Persist first; never report successful revocation when durable storage failed.
    await db.collection('revoked_sessions').doc(uid).set(doc, { merge: true });
    invalidateCollectionCache('revoked_sessions');
  } else if (isProductionEnv() && !allowMemoryFallbackInProd()) {
    throw new Error('本番環境でセッション失効情報を保存できません（Firestoreが未設定です）');
  }
  getMemoryStore('revoked_sessions').set(uid, doc);
}

export async function isSessionRevoked(user) {
  if (!user?.id) return false;
  const uid = String(user.id).trim();
  let rev = null;
  const db = getFirestoreDb();
  if (db) {
    // Authentication must fail closed if the revocation state cannot be verified.
    const snap = await db.collection('revoked_sessions').doc(uid).get();
    if (snap.exists) rev = snap.data() || null;
    if (rev) getMemoryStore('revoked_sessions').set(uid, rev);
  } else {
    if (isProductionEnv() && !allowMemoryFallbackInProd()) {
      throw new Error('本番環境でセッション状態を確認できません（Firestoreが未設定です）');
    }
    rev = getMemoryStore('revoked_sessions').get(uid) || null;
  }
  if (rev?.revokedAtMs && user.iat) {
    const revSec = Math.floor(Number(rev.revokedAtMs) / 1000);
    if (Number(user.iat) <= revSec) return true;
  }
  const liveAcc = await getDocById('accounts', uid);
  if (!liveAcc) return true;
  if (liveAcc.status === '無効' || liveAcc.status === '承認待ち') return true;
  if (liveAcc.passwordChangedAt && user.iat) {
    const pwSec = Math.floor(new Date(liveAcc.passwordChangedAt).getTime() / 1000);
    if (Number.isFinite(pwSec) && Number(user.iat) < pwSec) return true;
  }
  return false;
}

export async function requireAuth(req, allowedRoles = [], { allowPasswordChangeOnly = false } = {}) {
  const authHeader = req.headers?.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const user = verifySessionToken(token);
  if (!user) {
    return { ok: false, status: 401, error: '認証が必要です（再ログインしてください）' };
  }
  if (await isSessionRevoked(user)) {
    return { ok: false, status: 401, code: 'SESSION_REVOKED', error: 'セッションが無効化されています（再ログインしてください）' };
  }
  if (user.mustChangePassword && !allowPasswordChangeOnly) {
    return {
      ok: false,
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
      error: '初回ログインまたはセキュリティ要件のため、先にパスワード変更を完了してください',
    };
  }
  if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return { ok: false, status: 403, error: 'この操作を行う権限がありません' };
  }
  return { ok: true, user };
}

const LOGIN_ATTEMPTS = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export function getClientIp(req) {
  return (
    String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim() ||
    String(req.headers?.['x-real-ip'] || '').trim() ||
    'unknown_ip'
  );
}

export function getRateLimitKey(req, loginId = '') {
  const ip = getClientIp(req);
  const idPart = String(loginId || '').trim().toLowerCase() || '__unknown__';
  return `${ip}:${idPart}`;
}

export function getIpRateLimitKey(req) {
  return `ip:${getClientIp(req)}`;
}

function rateLimitDocId(key) {
  return crypto.createHash('sha256').update(String(key || '')).digest('hex');
}

export async function checkLoginRateLimit(key) {
  const now = Date.now();
  let entry = LOGIN_ATTEMPTS.get(key) || null;
  const db = getFirestoreDb();
  if (db) {
    try {
      const snap = await db.collection('login_rate_limits').doc(rateLimitDocId(key)).get();
      if (snap.exists) {
        const dbEntry = snap.data();
        if (!entry || (dbEntry.updatedAtMs || 0) > (entry.updatedAtMs || 0)) {
          entry = dbEntry;
          LOGIN_ATTEMPTS.set(key, dbEntry);
        }
      }
    } catch {
      // fallback to memory entry
    }
  }
  if (!entry) return { locked: false, remainingSec: 0 };
  if (entry.lockUntil && entry.lockUntil > now) {
    return {
      locked: true,
      remainingSec: Math.ceil((entry.lockUntil - now) / 1000),
    };
  }
  if (entry.lockUntil && entry.lockUntil <= now) {
    LOGIN_ATTEMPTS.delete(key);
  }
  return { locked: false, remainingSec: 0 };
}

export async function recordLoginFailure(key, maxAttempts = MAX_LOGIN_ATTEMPTS) {
  const now = Date.now();
  const prev = LOGIN_ATTEMPTS.get(key) || { count: 0, firstAt: now, lockUntil: 0 };
  const nextEntry =
    now - prev.firstAt > LOCKOUT_WINDOW_MS
      ? { key, count: 1, firstAt: now, lockUntil: 0, updatedAtMs: now }
      : {
          key,
          count: prev.count + 1,
          firstAt: prev.firstAt,
          lockUntil: prev.count + 1 >= maxAttempts ? now + LOCKOUT_WINDOW_MS : 0,
          updatedAtMs: now,
        };
  LOGIN_ATTEMPTS.set(key, nextEntry);
  const db = getFirestoreDb();
  if (db) {
    try {
      await db.collection('login_rate_limits').doc(rateLimitDocId(key)).set(nextEntry, { merge: true });
    } catch {
      // ignore persistence error
    }
  }
}

export async function clearLoginFailures(key) {
  LOGIN_ATTEMPTS.delete(key);
  const db = getFirestoreDb();
  if (db) {
    try {
      await db.collection('login_rate_limits').doc(rateLimitDocId(key)).delete();
    } catch {
      // ignore cleanup error
    }
  }
}

export function namesMatch(a, b) {
  const ka = normalizeNameKey(a);
  const kb = normalizeNameKey(b);
  if (!ka || !kb) return false;
  return ka === kb || ka.includes(kb) || kb.includes(ka);
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sendJson(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.end(JSON.stringify(body));
}

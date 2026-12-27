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

/** Release a LINE identity mapping when its owning account is deleted. */
export async function releaseLineIdentity(accountId, lineUserId) {
  const id = String(accountId || '').trim();
  const uid = String(lineUserId || '').trim();
  if (!id || !uid) return false;
  const linkId = crypto.createHash('sha256').update(uid).digest('hex');
  const db = getFirestoreDb();
  if (db) {
    return db.runTransaction(async (tx) => {
      const ref = db.collection('line_user_links').doc(linkId);
      const snap = await tx.get(ref);
      if (!snap.exists || String(snap.data().accountId || '') !== id) return false;
      tx.delete(ref);
      return true;
    });
  }
  shouldUseMemoryFallback(null);
  const links = getMemoryStore('line_user_links');
  const link = links.get(linkId);
  if (!link || String(link.accountId) !== id) return false;
  links.delete(linkId);
  return true;
}

/**
 * Atomically claim a verified LINE identity for one GRIT account.
 * The hashed link document provides a unique constraint across concurrent requests.
 */
export async function claimLineIdentity(accountId, lineUserId, { accountData = null } = {}) {
  const id = String(accountId || '').trim();
  const uid = String(lineUserId || '').trim();
  if (!id || !uid) return { ok: false, reason: 'invalid_input' };

  const legacyMatches = await listDocs('accounts', { lineUserId: uid }, { cacheTtlMs: 0 });
  if (legacyMatches.some((item) => String(item.id) !== id)) {
    return { ok: false, reason: 'line_already_linked' };
  }
  const linkId = crypto.createHash('sha256').update(uid).digest('hex');
  const db = getFirestoreDb();
  const now = new Date().toISOString();

  if (db) {
    return db.runTransaction(async (tx) => {
      const accountRef = db.collection('accounts').doc(id);
      const linkRef = db.collection('line_user_links').doc(linkId);
      const [accountSnap, linkSnap] = await Promise.all([tx.get(accountRef), tx.get(linkRef)]);
      if (accountData && accountSnap.exists) return { ok: false, reason: 'account_exists' };
      if (!accountData && !accountSnap.exists) return { ok: false, reason: 'account_not_found' };
      const current = accountSnap.exists ? accountSnap.data() : {};
      if (current.lineUserId && String(current.lineUserId) !== uid) return { ok: false, reason: 'account_has_other_line' };
      if (linkSnap.exists && String(linkSnap.data().accountId || '') !== id) return { ok: false, reason: 'line_already_linked' };

      if (accountData) {
        tx.create(accountRef, { ...accountData, id, lineUserId: uid, lineIdentityVerifiedAt: now, updatedAt: now });
      } else {
        tx.set(accountRef, { lineUserId: uid, lineIdentityVerifiedAt: now, updatedAt: now }, { merge: true });
      }
      if (!linkSnap.exists) tx.create(linkRef, { accountId: id, createdAt: now });
      invalidateCollectionCache('accounts');
      return { ok: true, account: { ...current, ...(accountData || {}), id, lineUserId: uid, lineIdentityVerifiedAt: now } };
    });
  }

  shouldUseMemoryFallback(null);
  const accounts = getMemoryStore('accounts');
  const links = getMemoryStore('line_user_links');
  if (accountData && accounts.has(id)) return { ok: false, reason: 'account_exists' };
  if (!accountData && !accounts.has(id)) return { ok: false, reason: 'account_not_found' };
  const current = accounts.get(id) || {};
  if (current.lineUserId && String(current.lineUserId) !== uid) return { ok: false, reason: 'account_has_other_line' };
  const link = links.get(linkId);
  if (link && String(link.accountId) !== id) return { ok: false, reason: 'line_already_linked' };
  const next = { ...current, ...(accountData || {}), id, lineUserId: uid, lineIdentityVerifiedAt: now, updatedAt: now };
  accounts.set(id, next);
  links.set(linkId, { id: linkId, accountId: id, createdAt: now });
  return { ok: true, account: next };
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

export { MIN_PASSWORD_LENGTH, validatePasswordStrength, hashPassword, verifyPassword } from '../lib/password-security.js';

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
  if (user.role === 'hq' && user.hqSmsVerified !== true) {
    return { ok: false, status: 401, code: 'HQ_SMS_REQUIRED', error: '本部IDはSMS 2要素認証が必要です。再ログインしてください。' };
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

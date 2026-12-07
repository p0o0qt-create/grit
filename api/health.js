import { isFirestoreEnabled, isProductionEnv, sendJson } from './_utils.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader?.('Allow', 'GET');
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  try {
    const firestore = isFirestoreEnabled();
    const production = isProductionEnv();
    const storage = firestore ? 'firestore' : (production ? 'unconfigured' : 'memory-fallback');
    const ok = firestore || !production;
    return sendJson(res, ok ? 200 : 503, {
      ok,
      version: 'v45',
      storage,
      timestamp: new Date().toISOString(),
    });
  } catch {
    return sendJson(res, 503, { ok: false, version: 'v45', error: 'Service unavailable' });
  }
}

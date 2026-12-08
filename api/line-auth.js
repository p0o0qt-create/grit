import { sendJson } from './_utils.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  const liffId = String(process.env.LINE_LIFF_ID || '').trim();
  const channelId = String(process.env.LINE_LOGIN_CHANNEL_ID || '').trim();
  if (!liffId || !channelId) {
    return sendJson(res, 503, { ok: false, error: 'LINE LIFF設定が未完了です。管理者へお問い合わせください。' });
  }
  return sendJson(res, 200, { ok: true, liffId });
}

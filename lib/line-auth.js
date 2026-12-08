const LINE_VERIFY_URL = 'https://api.line.me/oauth2/v2.1/verify';

/** Verify a LIFF ID token with LINE's official token verification endpoint. */
export async function verifyLineIdToken(idToken, {
  fetchImpl = globalThis.fetch,
  env = process.env,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  const token = String(idToken || '').trim();
  const channelId = String(env.LINE_LOGIN_CHANNEL_ID || '').trim();
  if (!channelId) return { ok: false, error: 'LINE_LOGIN_CHANNEL_ID が設定されていません', code: 'LINE_NOT_CONFIGURED' };
  if (!token || token.length > 10000) return { ok: false, error: 'LINE認証トークンがありません', code: 'LINE_TOKEN_REQUIRED' };
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'LINE認証通信を利用できません', code: 'LINE_VERIFY_UNAVAILABLE' };

  let response;
  try {
    response = await fetchImpl(LINE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: token, client_id: channelId }),
    });
  } catch {
    return { ok: false, error: 'LINE認証サーバーとの通信に失敗しました', code: 'LINE_VERIFY_UNAVAILABLE' };
  }
  if (!response.ok) return { ok: false, error: 'LINE認証トークンが無効または期限切れです', code: 'LINE_TOKEN_INVALID' };

  let claims;
  try { claims = await response.json(); } catch {
    return { ok: false, error: 'LINE認証応答を確認できません', code: 'LINE_VERIFY_INVALID_RESPONSE' };
  }
  const current = now();
  if (
    String(claims.aud || '') !== channelId ||
    String(claims.iss || '') !== 'https://access.line.me' ||
    !String(claims.sub || '').trim() ||
    !Number.isFinite(Number(claims.exp)) || Number(claims.exp) <= current ||
    (claims.iat !== undefined && (!Number.isFinite(Number(claims.iat)) || Number(claims.iat) > current + 60))
  ) {
    return { ok: false, error: 'LINE認証情報の発行元・対象・有効期限を確認できません', code: 'LINE_CLAIMS_INVALID' };
  }
  return { ok: true, lineUserId: String(claims.sub), displayName: String(claims.name || '') };
}

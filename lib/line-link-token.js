import crypto from "node:crypto";

const TTL_MS = 24 * 60 * 60 * 1000; // 24時間

function getSecret() {
  const secret = process.env.LINE_LINK_TOKEN_SECRET;
  if (!secret) {
    throw new Error("LINE_LINK_TOKEN_SECRET is not configured");
  }
  return secret;
}

function base64UrlEncode(input) {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64UrlDecode(input) {
  return Buffer.from(input, "base64url").toString("utf8");
}

/**
 * 新規登録画面へ渡す署名付きトークンを生成
 */
export function createLineLinkToken(lineUserId, ttlMs = TTL_MS) {
  if (!/^U[0-9a-f]{32}$/.test(lineUserId)) {
    throw new Error("Invalid LINE userId format");
  }

  const payload = {
    uid: lineUserId,
    exp: Date.now() + ttlMs,
    jti: crypto.randomUUID(),
  };

  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto
    .createHmac("sha256", getSecret())
    .update(encodedPayload)
    .digest("base64url");

  return `${encodedPayload}.${sig}`;
}

/**
 * トークンを検証し、有効であれば lineUserId を返す
 */
export function verifyLineLinkToken(token) {
  if (typeof token !== "string" || !token.includes(".")) {
    return { valid: false, reason: "malformed" };
  }

  const [encodedPayload, providedSig] = token.split(".");
  if (!encodedPayload || !providedSig) {
    return { valid: false, reason: "malformed" };
  }

  const expectedSig = crypto
    .createHmac("sha256", getSecret())
    .update(encodedPayload)
    .digest("base64url");

  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: "invalid_signature" };
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(encodedPayload));
  } catch {
    return { valid: false, reason: "invalid_payload" };
  }

  if (!payload?.uid || typeof payload.exp !== "number") {
    return { valid: false, reason: "missing_claims" };
  }

  if (Date.now() > payload.exp) {
    return { valid: false, reason: "expired" };
  }

  return { valid: true, lineUserId: payload.uid, exp: payload.exp };
}
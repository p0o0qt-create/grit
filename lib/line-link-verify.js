import { verifyLineLinkToken } from "../lib/line-link-token.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const token = typeof req.query?.lt === "string" ? req.query.lt : "";
  const result = verifyLineLinkToken(token);

  if (!result.valid) {
    return res.status(400).json({
      ok: false,
      reason: result.reason,
      message: "リンクの有効期限が切れているか、無効なURLです。",
    });
  }

  return res.status(200).json({
    ok: true,
    lineUserId: result.lineUserId,
  });
}
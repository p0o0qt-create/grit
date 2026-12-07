import crypto from "node:crypto";
import { createLineLinkToken } from "../lib/line-link-token.js";
// 既存の Firestore 初期化やアカウント検索関数がある場合はそちらを利用してください
// import { db } from "./_utils.js";

function verifyLineSignature(rawBody, signatureHeader, channelSecret) {
  if (!signatureHeader || !channelSecret) return false;
  const hash = crypto
    .createHmac("sha256", channelSecret)
    .update(rawBody)
    .digest("base64");

  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(hash, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function readRawBody(req) {
  if (req.rawBody) {
    return Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(req.rawBody, "utf8");
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function replyMessage(replyToken, messages, channelAccessToken) {
  const res = await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${channelAccessToken}`,
    },
    body: JSON.stringify({ replyToken, messages }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`LINE reply failed (${res.status}): ${errText}`);
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const channelSecret = process.env.LINE_CHANNEL_SECRET;
  const channelAccessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const appBaseUrl = process.env.APP_BASE_URL; // 例: https://grit-app.vercel.app

  if (!channelSecret || !channelAccessToken || !appBaseUrl) {
    return res.status(500).json({ error: "Missing required environment variables" });
  }

  const rawBody = await readRawBody(req);
  const signature = req.headers["x-line-signature"];

  if (!verifyLineSignature(rawBody, signature, channelSecret)) {
    return res.status(401).json({ error: "Invalid LINE signature" });
  }

  let body;
  try {
    body = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }

  const events = Array.isArray(body.events) ? body.events : [];

  for (const event of events) {
    if (event.type !== "follow") continue;

    const lineUserId = event.source?.userId;
    const replyToken = event.replyToken;
    if (!lineUserId || !replyToken) continue;

    // 必要に応じて既存アカウントの有無を確認（例: accounts コレクションで lineUserId 検索）
    // const existingSnap = await db.collection("accounts").where("lineUserId", "==", lineUserId).limit(1).get();
    // const isRegistered = !existingSnap.empty;

    const token = createLineLinkToken(lineUserId);
    const registerUrl = new URL("/register", appBaseUrl);
    registerUrl.searchParams.set("lt", token);

    await replyMessage(
      replyToken,
      [
        {
          type: "text",
          text:
            "グリット指導学院の友だち追加ありがとうございます。\n" +
            "以下のリンクから新規登録画面へ進むと、LINE IDが自動入力されます。\n\n" +
            registerUrl.toString(),
        },
      ],
      channelAccessToken
    );
  }

  return res.status(200).json({ ok: true });
}
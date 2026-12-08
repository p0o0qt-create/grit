# GRIT統合システム v46

## v46の認証方式

新規登録とログインはLINE LIFF認証を必須とします。通常のWeb登録・パスワードのみのログイン・LINE User IDの手入力は受け付けません。

1. LINE公式アカウントまたは案内されたLIFF URLからアプリを開き、LINEログインを完了します。
2. 画面のLIFF SDKがIDトークンを取得します。
3. APIサーバーがLINE公式のIDトークン検証APIへ照会し、`LINE_LOGIN_CHANNEL_ID`に対する有効なトークンか確認します。
4. 新規登録では検証済みLINE User IDをアカウントへ一意に紐づけ、「承認待ち」で登録します。
5. 既存アカウントは初回ログイン時にGRITログインID・パスワードと検証済みLINE IDを照合し、未連携の場合は初回に限り安全に連携します。以降のログインでは同じLINEアカウントが必須です。

## 必須環境変数

- `LINE_LIFF_ID`: LINE Developersで発行したLIFF ID
- `LINE_LOGIN_CHANNEL_ID`: LIFFアプリが属するLINE LoginチャネルID（数値のチャネルID）
- `LINE_CHANNEL_ACCESS_TOKEN`: LINE Messaging API通知用チャネルアクセストークン
- `SESSION_SECRET`: GRITセッション署名用の長いランダムシークレット
- Firebase Admin SDK認証情報（`FIREBASE_SERVICE_ACCOUNT_JSON`または個別項目）

`.env.example`を参照してください。秘密情報をソースコードやZIPへ含めないでください。

## LINE Developers設定

1. Provider配下にLINE LoginチャネルとMessaging APIチャネルを用意します（既存のMessaging APIチャネルがある場合は、同じProvider配下でLINE Loginチャネルを作成します）。
2. LINE LoginチャネルでLIFFアプリを追加し、Scopeに`openid`と`profile`を設定します。
3. LIFF Endpoint URLをデプロイ済みGRITアプリのURLに設定します。
4. 発行されたLIFF IDとLINE LoginチャネルIDを環境変数に設定します。
5. LIFF URLをLINE公式アカウントのリッチメニュー等から案内します。
6. LINE DevelopersのLIFFテスト環境で、新規登録・既存アカウント初回連携・通常ログインを確認します。

## デプロイ・テスト

```bash
npm install
npm test
npm run check
```

`/api/health`が`v46`と`storage: firestore`を返すことを確認してください。本番環境ではFirestoreを必須とし、`ALLOW_MEMORY_FALLBACK_IN_PROD=false`を維持してください。

## 既存データ移行

- 既存の`accounts.lineUserId`は保持します。初回の本人ログイン時に`line_user_links`へ一意リンクを登録します。
- 同じLINE User IDが複数アカウントに登録されていないか、デプロイ前にFirestoreで確認・整理してください。
- LINE ID未登録の既存アカウントは、本人がLIFF経由でGRIT ID・パスワードを使って初回ログインした時に連携されます。
- 初期本部管理者も同様に、LIFF認証と初期ログインID・パスワードで初回連携します。

## 制約

本版の自動テストはLINEトークン検証の要求形式・失効・audience・issuer、未検証の生LINE User ID拒否、ローカルストレージ上の重複紐づけ拒否等を検証します。実際のLINE Developers設定、LIFF画面遷移、Firestore本番トランザクション、Messaging API送信は、実チャネル情報とデプロイURLが必要なためこの環境では統合確認していません。

LINE本人認証とLINE公式アカウントの友だち登録は別です。本版は友だち状態を自動判定せず、`lineFriendStatus: unknown`として扱います。友だち状態の正確な同期には、LINE Messaging API Webhookの署名検証とfollow/unfollowイベント処理を別途設定してください。

# GRIT統合システム v45

## セットアップ

1. Node.js 20以降を用意します。
2. プロジェクトルートで `npm install` を実行します。
3. `.env.example` を参考に、実行環境へFirebase Admin SDKの認証情報と `SESSION_SECRET` を設定します。秘密情報を `.env.example` やZIPへ書き込まないでください。
4. Firestoreに `monthly_templates`、`student_quotas`、`teachers_master` 等の本番データを登録します。`examples/` 内のJSONは形式確認用であり、自動読込されません。
5. `npm test` と `npm run check` を実行します。
6. Vercel等へデプロイし、`/api/health` が `version: v45` と `storage: firestore` を返すことを確認します。

## v45の主な変更

- `public/index.html` に埋め込まれていたCSSとJavaScriptを `public/assets/styles.css`、`public/assets/app.js` に分離しました。画面構造と既存のフロントエンド処理は維持しています。
- スケジュールAPI内の共有ロジックを `lib/schedule-api-helpers.js` に分離しました。支部スコープ、担当講師判定、候補ID抽出、未提出報告計算などを独立させています。
- パスワードポリシーとscryptハッシュ処理を `lib/password-security.js` に分離し、既存APIからは `api/_utils.js` 経由で同じ関数名を利用できるようにしました。
- パスワード、スケジュール権限判定、未提出報告計算、フロントエンド資産構成のテストを追加しました。
- `npm test` と `npm run check` を追加・整備しました。
- ヘルスチェックのバージョン表示、README、CHANGELOG、環境変数サンプルをv45に統一しました。

## ディレクトリ構成

- `public/index.html`: 配信HTML
- `public/assets/`: CSS・ブラウザJavaScript
- `api/`: Vercel APIルート
- `lib/`: 業務ロジック・API共通ヘルパー・セキュリティ処理
- `tests/`: Node.js自動テスト
- `examples/`: 架空の形式確認用データ（本番自動読込なし）

## セキュリティ・運用上の注意

- 本番環境ではFirestoreを必須とし、`ALLOW_MEMORY_FALLBACK_IN_PROD=false` を維持してください。
- `SESSION_SECRET` は十分に長いランダム値を設定し、ソースコードやZIPへ含めないでください。
- Firebaseサービスアカウント鍵、LINEチャネルアクセストークン、実データCSVをGitや配布ZIPに含めないでください。
- 銀行CSVはプレビュー結果、未照合行、重複行、過入金を確認してから本取込してください。
- `examples/sample-seed-data/` は架空データです。実在する生徒・講師情報に置き換えて配布しないでください。

## 既知の制約・未検証事項

- `api/schedules.js`、`api/accounts.js`、`api/_utils.js` はまだ比較的大きく、APIアクション単位の全面分割は今後の課題です。
- 今回のテストはNode.js上の単体テストと構文検査です。Firebase/Vercel本番環境での権限設定、Firestoreトランザクション、LINE通知、実銀行CSV、負荷・同時更新の統合試験は実施していません。
- 本番投入前にテスト用Firestoreまたはステージング環境で、全ロールの閲覧・更新権限とデータ移行を確認してください。

## バージョン

`package.json` および `/api/health` は `45.0.0` / `v45` を返します。変更履歴は `CHANGELOG-v45.md` を参照してください。

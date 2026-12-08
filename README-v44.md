# GRIT統合システム v44

## セットアップ

1. Node.js 20以降を用意します。
2. プロジェクトルートで `npm install` を実行します。
3. `.env.example` を参考に、実行環境へFirebase Admin SDKの認証情報と `SESSION_SECRET` を設定します。実際の秘密情報を `.env.example` やZIPへ書き込まないでください。
4. Firestoreに `monthly_templates`、`student_quotas`、`teachers_master` 等の本番データを登録します。v44はZIP内のサンプルJSONを本番データとして自動読込しません。
5. `npm test` で自動テストを実行します。
6. Vercel等へデプロイし、`/api/health` が `ok: true` と `storage: firestore` を返すことを確認します。

## データ・セキュリティ上の注意

- `examples/sample-seed-data/` は形式確認用の架空データです。実在する生徒・講師データを格納しないでください。
- サンプルデータはアプリから自動読込されません。初期データ投入は内容を確認したうえで、管理された手順でFirestoreへ行ってください。
- 本番環境ではFirestoreを必須とし、`ALLOW_MEMORY_FALLBACK_IN_PROD=false` を維持してください。
- `SESSION_SECRET` は十分に長いランダム値を設定し、定期的に管理してください。
- Firebaseサービスアカウント鍵、LINEチャネルアクセストークン、実データCSVはGitや配布ZIPに含めないでください。
- 銀行CSVはプレビュー結果、未照合行、重複行、過入金を確認してから本取込してください。
- `/api/health` は稼働状態とストレージ種別のみ返し、アカウント数・生徒数等の内部件数を公開しません。

## フロントエンド

`public/index.html` を唯一の配信HTMLとして使用します。従来のルート直下 `index.html` は二重管理を避けるため削除しました。Vercelのルーティングは `vercel.json` の設定を使用します。

## 既知の改善継続項目

- `api/schedules.js` は依然として大きなAPIモジュールです。今回の変更では動作影響を抑えるため全面分割を避けました。次段階ではGET/POSTアクションを責務ごとに分離し、認可・同時更新のAPI統合テストを追加することを推奨します。

## テストと未検証事項

`npm test` はローカルのNode.jsテストです。Firebase/Vercel本番環境での権限設定、Firestoreトランザクション、LINE通知、負荷・同時更新、実銀行CSVとの照合は、デプロイ先で別途検証してください。

## v44の変更

詳細は `CHANGELOG-v44.md` を参照してください。

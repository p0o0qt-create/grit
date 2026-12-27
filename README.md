# GRIT指導学院 月次指示LINE送信・講師登録・CSV取込 パッケージ

このZIPには、以下の機能実装用ファイルが含まれています。

## 同梱ファイル構成
- `frontend/hq-instruction.html` : 月次スケジュール 本部指示・LINE送信フォーム
- `frontend/hq-instruction.js` : フォーム制御・LINE文面プレビュー・送信ロジック
- `frontend/hq-instruction.css` : 共通フォームスタイル（月次指示・講師登録・CSV取込）
- `frontend/instructor-register.html` : 講師登録フォーム
- `frontend/instructor-register.js` : 講師登録送信ロジック
- `frontend/csv-import.html` : CSV一括取込パネル
- `frontend/csv-import.js` : 文字コード判定・ドライラン・確定取込ロジック
- `api/schedules.js` : 本部指示保存ハンドラ（バリデーション・バージョン管理）
- `api/line-push.js` : 担当講師へのLINE Push送信ハンドラ（冪等・並列制御・ログ記録）
- `api/accounts.js` : 講師アカウント登録ハンドラ（Auth作成・Firestore保存）
- `api/import-csv.js` : CSV一括取込ハンドラ（講師・月次スケジュール・銀行入金）
- `templates/instructors_sample.csv` : 講師マスタCSV取込テンプレート
- `templates/schedules_sample.csv` : 月次スケジュール割当CSV取込テンプレート
- `templates/bank_sample.csv` : 銀行入金CSV取込テンプレート

## 導入メモ
1. 各 `api/*.js` は既存の Vercel ESM Serverless Functions のエントリポイントから、`Authorization: Bearer <ID_TOKEN>` 検証後に `actor`（`{ uid, role }`）を渡して呼び出してください。
2. 環境変数 `LINE_CHANNEL_ACCESS_TOKEN` を Vercel に設定してください。
3. 既存 `accounts` コレクションの講師データには、必要に応じて `employmentStatus: 'active'`、`receiveHqInstructionPush: true`、`lineLinkStatus` を補完してください。

# GRIT指導学院 月次指示LINE送信・講師登録・CSV取込 パッケージ (v3)

Vercel の **サーバーレス関数12個制限** を回避するため、`api/import-csv.js` を `lib/import-csv-handler.js` へ移動し、既存の `api/import-bank-csv.js` から分岐統合する構成へ更新しました。

## 同梱ファイル構成
- `vercel.json` : `/api/import-csv` を `/api/import-bank-csv` へ集約する rewrite 設定
- `package.json` : v48.0.0 構成（`npm run check` / `npm test`）
- `.env.example` : v47 環境変数サンプル
- `public/index.html` : ポータル基盤HTML
- `public/assets/hq-instruction.html` / `.js` / `.css` : 月次スケジュール 本部指示・LINE送信フォーム
- `public/assets/monthly-schedule-table.css` / `.js` : 月次スケジュール一覧（色分け廃止・デフォルトソート「日付→支部→コマ→担当講師」・日付単位交互色）
- `public/assets/instructor-register.html` / `.js` : 講師登録フォーム
- `public/assets/csv-import.html` / `.js` : CSV一括取込パネル
- `api/import-bank-csv.js` : 銀行CSV・講師CSV・月次スケジュールCSV 統合ルーター
- `api/schedules.js` : 本部指示保存ハンドラ
- `api/line-push.js` : 担当講師へのLINE Push送信ハンドラ
- `api/accounts.js` : 講師アカウント登録ハンドラ
- `lib/import-csv-handler.js` : CSV一括取込の共通ロジック（`api/` 外に配置し関数数カウント対象外）
- `templates/instructors_sample.csv` : 講師マスタCSVテンプレート
- `templates/schedules_sample.csv` : 月次スケジュール割当CSVテンプレート
- `templates/bank_sample.csv` : 銀行入金CSVテンプレート
- `sample-bank-import.csv` : 銀行入金CSVサンプル

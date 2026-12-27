# GRIT指導学院 月次指示LINE送信・講師登録・CSV取込 パッケージ (v2)

v2では以下の変更を追加しています。
- `frontend/monthly-schedule-table.css` / `frontend/monthly-schedule-table.js` を追加
  - ステータスによる色分けを廃止
  - デフォルト並び順を **日付 → 支部 → コマ → 担当講師**（昇順・自然順）に固定
  - **日付単位**で背景色を交互（白 / 薄いグレー）に表示
- `frontend/hq-instruction.html` / `js` / `css`、`instructor-register.*`、`csv-import.*`、`api/*.js`、`templates/*.csv` を同梱
- 指導報告書の代行引継ぎチェック欄・状態は不要のため含めていません（既存画面からも削除する旨を記載）

## 同梱ファイル構成
- `frontend/hq-instruction.html` : 月次スケジュール 本部指示・LINE送信フォーム
- `frontend/hq-instruction.js` : フォーム制御・LINE文面プレビュー・送信ロジック
- `frontend/hq-instruction.css` : 共通フォームスタイル（月次指示・講師登録・CSV取込）
- `frontend/monthly-schedule-table.css` : 月次スケジュール一覧（色分け廃止・日付単位交互色）
- `frontend/monthly-schedule-table.js` : 月次スケジュール一覧（デフォルトソート・描画ロジック）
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

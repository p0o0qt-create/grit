# CHANGELOG v45

## 保守性・構成

- `public/index.html` のインラインCSSを `public/assets/styles.css` へ分離。
- `public/index.html` のインラインES moduleを `public/assets/app.js` へ分離。画面要素・既存イベント処理・API呼び出しは移動のみとし、機能変更を避けた。
- スケジュールAPIの共有ヘルパー（未提出報告計算、支部スコープ、担当講師判定、関連ID抽出、保護者の生徒名解決）を `lib/schedule-api-helpers.js` に分離。
- パスワードポリシー・scryptハッシュ処理を `lib/password-security.js` に分離し、既存の `api/_utils.js` の公開関数名を維持。

## テスト・設定

- パスワードの最小長、ハッシュ検証、空パスワード拒否のテストを追加。
- スケジュールの支部境界、講師担当判定、未提出報告計算のテストを追加。
- フロントエンド資産の分離・参照整合性テストを追加。
- `npm run check` によるAPI・lib・ブラウザJavaScriptの構文検査を追加。
- package version、health version、README、CHANGELOG、`.env.example` をv45に更新。

## 検証

- `npm test`: 18件成功。
- `npm run check`: 成功。
- ZIP整合性検査: 作成時に実施。

## 留意事項

Firebase/Vercel/LINE実環境の統合試験、負荷試験、実銀行CSVでの照合試験は未実施。`api/schedules.js` のアクション単位の全面分割、および `api/accounts.js`・`api/_utils.js` の追加分割は、API互換性と権限動作の統合試験を伴う次段階の課題として残す。

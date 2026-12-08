# v46 変更履歴

## LINE経由登録への統一
- 新規登録申請にLIFF認証を必須化。ブラウザから送られる生のLINE User IDや友だち登録チェック値を本人確認として扱わない。
- LINE IDトークンをサーバーからLINE公式検証APIへ照会し、署名検証済みの`sub`をLINE User IDとして使用。
- ログインにもLIFF IDトークンを必須化。GRITログインID・パスワードとLINE本人確認を組み合わせ、初回ログイン時に既存アカウントへ安全にLINE IDを紐づける。
- `line_user_links`コレクションのハッシュキーとFirestoreトランザクションで、同一LINE IDの複数アカウント紐づけを防止。
- 管理画面でのLINE User ID手入力を廃止。アカウントのLINE連携は本人のLIFF認証経由のみ。
- LINE認証と公式アカウントの友だち状態を混同しないよう画面説明を変更。友だち状態は未確認として保持。
- LIFF設定用API、LINE認証検証API、IDトークン検証テストを追加。

## 運用上の注意
- `LINE_LIFF_ID`、`LINE_LOGIN_CHANNEL_ID`をデプロイ環境へ設定する。
- LIFFアプリのエンドポイントURLを本番WebアプリURLに設定し、LINE Developersで必要な権限（openid/profile）を有効化する。
- LINE LoginチャネルとMessaging APIチャネルは同一Provider配下で構成する。通知には従来どおり`LINE_CHANNEL_ACCESS_TOKEN`が必要。
- 既存アカウントのLINE IDが複数アカウントに重複している場合は、事前にデータを整理する。既存のLINE IDは初回ログイン時にリンク台帳へ登録される。
- 本番ではFirestoreを必須とする。LINE IDの一意制約はFirestoreトランザクションで実施する。
- LINE公式アカウントの友だち状態をWebhookで同期する機能は本版では実装していない。LIFF認証成功だけで友だち登録済みとは判定しない。

# 桔梗野バイオレッツ少年野球チーム

[公式サイト](https://kikyono-violets.xyz/) の Angular アプリです。公開ファイルを Workers Static Assets で配信し、同じ Worker が問い合わせと音声の部分配信を処理します。正規ドメインへの転送は Cloudflare のゾーンで行います。サーバーの設定は [cloudflare.config.ts](cloudflare.config.ts) にまとめています。

## 開発と検証

`angular.json` のあるリポジトリ直下で作業します。[Angular の対応表](https://angular.dev/reference/versions)に合わせて Node.js 22.22.3 以降の 22 系、24.15.0 以降の 24 系、または 26 系を使用してください。

```sh
npm ci --ignore-scripts
npm run dev
```

開発画面は [localhost のポート 3000](http://localhost:3000/) です。ローカルビルドとテストは本番の秘密情報なしで動作します。

| コマンド | 動作 |
| --- | --- |
| `npm test` | 画面の構成、入力検証、通知内容、エラー応答、静的プレビューの保護を確認 |
| `npm run build` | Angular の本番用 `dist/` を生成し、ファイル一覧、画像のメタデータ、JavaScript・CSS の整合性を検査 |
| `npm run preview` | [静的プレビュー](http://127.0.0.1:3000/) を起動。問い合わせは送信しない |
| `npm run build:cloudflare` | サイトの配信用ファイルと監視用の照合データをそれぞれの `.cloudflare/output/` にまとめる |
| `npm run test:cloudflare` | ビルド済みの Worker を Miniflare で実行し、全ファイルの配信、送信制限、同時送信、期限切れ処理を確認。実際のメールは送信しない |
| `npm run verify:live` | ビルド済みの全ファイルと公開先の応答、音声の部分配信、転送、API を GET で照合。確認用ホストは末尾に `-- bootstrap` を付ける |
| `npm run verify:zone` | ログイン済みの公式 CLI で DNS、証明書、TLS、転送、アクセス制限、メール送信ドメイン、必須シークレットの登録を読み取り専用で点検 |
| `npm run verify:monitor` | 本番サイト、メール認証用 DNS、非公開設定、最新の点検記録と未送信通知を確認。点検ではメールを送信しない |
| `npm run check` | 型検査、全テスト、ビルド、デプロイのドライラン、依存関係の監査を実行。監査にはネットワーク接続が必要 |

## 公開と運用

[Cloudflare への移行・運用手順](docs/cloudflare.md) に沿って DNS、証明書、メール送信、シークレットを準備してから `npm run deploy` を実行します。通常はサイトの `kikyono-violets` と非公開の `kikyono-violets-monitor` を同時に更新します。GitHub への push だけでは公開されません。ルートドメインと `www` の Workers Routes を設定します。DNS と転送ルールはゾーン側で管理します。公開した後は `npm run verify:zone`、`npm run verify:live`、`npm run verify:monitor` で結果を確認します。プロジェクト全体や `dist/` だけをアップロードすると、問い合わせ API と保護ヘッダーが正しく動作しません。

- [セキュリティ監視](monitor/cloudflare.config.ts) は毎分実行します。Cloudflare メールで毎朝 9 時（日本時間）に日報を、異常検知時と復旧時には個別の通知を送ります。監視の範囲と復旧手順は[運用手順](docs/cloudflare.md)をご覧ください。
- CSP とその他の HTTP ヘッダーは [server/headers.mjs](server/headers.mjs) で一元管理します。CSS は `src/styles.css`、画像は明示した公開対象から読み込みます。
- [問い合わせ処理](server/contact.mjs) は本番ドメインからの JSON だけを受け付けます。送信先はチームの確認済みアドレスに固定し、受け付けが確認できた場合だけフォームをリセットします。
- 写真の公開前に撮影場所や撮影者などが含まれ得る EXIF・IPTC・XMP・コメントを除去してください。検査で検出するとファイル名と項目の種類だけを表示し、公開処理を中断します。写っている人物や背景と公開の同意は別途ご確認ください。
- 地図は利用者が読み込みボタンを押したときに Google へ接続します。
- `.env*`、`.dev.vars*`、`.cloudflare/`、`.vercel/`、認証情報や問い合わせの記録をリポジトリに追加しないでください。

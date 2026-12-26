# Cloudflare への移行と運用

## 構成

| 役割 | 設定 |
| --- | --- |
| 正規の公開先 | [kikyono-violets.xyz](https://kikyono-violets.xyz/) |
| 別名 | `www.kikyono-violets.xyz` の閲覧リクエストをパスとクエリを保って正規 URL へ転送 |
| Worker | `kikyono-violets`。公開対象は検査済みの `dist/` と、別に梱包するサーバー側の 3 モジュール |
| 送信元 | `contact@notify.kikyono-violets.xyz`。受信はチームが確認した既存の 1 アドレスのみ |
| 保存 | `ContactQuota` の SQLite に送信枠を保存。本文、氏名、メールアドレス、IP アドレスの平文は保存しない |
| ドメイン登録 | サーバーの移行後も Vercel で登録と更新を管理。登録契約の解約やドメイン移管は不要 |

## 移行時の確認記録

2026年12月26日（日本時間）に本番を切り替えました。次回の通常更新はリポジトリ直下で `npm run check`、`npm run deploy`、`npm run verify:zone`、`npm run verify:live` の順で行います。GitHub への push だけでは配信は更新されません。以下の初回切り替え手順は移行の記録と復旧時の参考用です。

- Cloudflare、Google、Quad9 の各公開 DNS で、ルートと `www` の配信先と送信用レコードを照合しました。Vercel では自動更新が有効です。Cloudflare 側には旧配信先を指すレコードを残していません。
- 公開ファイル 57 件がビルドと一致し、HTTPS、転送、セキュリティヘッダー、音声の部分再生を検証しました。確認用の `workers.dev` は公開していません。
- テスト用に送った 1 通が確認済みの受信トレイに到着し、フォームの受付 ID と一致しました。SPF、DKIM、DMARC はすべて合格しました。
- Vercel で Git 連携を解除し、本番配信を一時停止しました。旧 URL は `503 DEPLOYMENT_PAUSED`、アーカイブした旧フォームは `404`、公式サイトは `200` を確認しました。これらは移行当日の確認結果です。

## 配信と HTTPS

- [Workers Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/) で、`kikyono-violets.xyz/*` と `www.kikyono-violets.xyz/*` を同じ Worker に接続します。ゾーンの DNS はルートと `www` にそれぞれプロキシ有効の `AAAA` レコードを 1 件ずつ配置します。値の `100::` は[背後にサーバーを置かない構成用の予約アドレス](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)です。ここでプロキシを解除するとサイトに到達できません。ワイルドカードで別のホストを公開する必要はありません。
- ゾーンの SSL/TLS は Full (strict)、最低 TLS バージョンは 1.2、TLS 1.3 と Always Use HTTPS は有効にします。HTTPS 証明書が有効なことを確認してから本番のホストをプロキシします。
- Single Redirects のルール `canonical_www_kikyono` で、条件 `(http.host eq "www.kikyono-violets.xyz" and http.request.method in {"GET" "HEAD"})` を指定します。宛先は `concat("https://kikyono-violets.xyz", http.request.uri.path)`、転送コードは 307、クエリを保持します。これは Worker の外で動くゾーンの設定です。ゾーンを再作成した際はこのルールも復元します。
- HTML、画像、JS、CSS は Static Assets が直接配信します。ビルド時に保護ヘッダーを `_headers` に出力し、ファイル名にハッシュを付けた JS・CSS だけ長期キャッシュを許可します。トップの HTML は毎回再検証し、[自動の計測スクリプト挿入](https://developers.cloudflare.com/web-analytics/get-started/)を防ぐため `Cache-Control` に `no-transform` を指定します。CSP で外部スクリプトを許可する必要はありません。
- `/api/*` と `/assets/sounds/*` は Worker が先に処理します。音声はブラウザの単一バイト範囲指定に対応します。配信確認には [Cloudflare の静的配信の仕様](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) と [カスタムヘッダーの仕様](https://developers.cloudflare.com/workers/static-assets/headers/) も参照してください。

## 初回の切り替え

1. 既存サイトの DNS、証明書、フォームの動作と、旧環境に戻す方法を確認します。Cloudflare に現行のレコードを複製し、既存サイトを指すレコードは切り替えまで DNS のみで運用します。DNSSEC が有効な場合は委任先の変更と DS レコードの整合を先に確認します。
2. `npm run check` で本番用の構成を検証します。独自ドメインの接続前に限り、`node scripts/build-cloudflare.mjs bootstrap` で同じ Worker の確認用ビルドを作成します。`npx cf deploy --prebuilt --dry-run` で配信対象を確認します。初回は後述の 2 つのシークレットを登録してから公開します。既に本番運用中の Worker には確認用の構成を適用しないでください。
3. `npm run verify:live -- bootstrap` で確認用の `workers.dev` から全ファイルを取得し、内容、セキュリティヘッダー、音声の部分配信を検証します。検索登録と問い合わせ送信は確認用ホストで無効にしています。
4. [Vercel のドメイン管理](https://vercel.com/dashboard/domains)で対象ドメインを選び、[Nameservers の編集手順](https://vercel.com/docs/domains/managing-nameservers)に従います。このゾーンに割り当てられた `jaziel.ns.cloudflare.com` と `magnolia.ns.cloudflare.com` の 2 台を設定します。ゾーンを作り直した場合は割り当てを再確認してください。ドメイン登録元の設定で変更し、DNS レコードに NS を追加する操作は行いません。
5. Cloudflare でゾーンが Active、Universal SSL が有効、証明書がルートと `www` をカバーしていることを確認します。旧環境への接続はまだ維持します。
6. [Cloudflare Email Service](https://developers.cloudflare.com/email-service/get-started/send-emails/) の送信ドメインに `notify.kikyono-violets.xyz` を登録し、指定された MX、SPF、DKIM、DMARC をこの送信用サブドメイン配下に設定します。既存の受信設定を上書きしないでください。送信ドメインと宛先の確認が完了してから、次に進みます。
7. `npm run deploy` で 2 つの本番ルートを設定します。確認用の `workers.dev` とプレビュー URL は無効になります。置き換え対象が旧サイトのレコードだけであることを確認し、プロキシを有効にします。旧サイトを一時的に参照している場合は、先に新しい Worker の応答を確かめてから DNS を上記の `AAAA` へ変更します。
8. `npm run verify:live` を実行し、両ホストで HTTPS と転送を確認します。全公開ファイルをビルドと照合し、ブラウザからの HTML 要求でも改変されないことを検査します。`GET /api/contact` が `405` と `Allow: POST` を返すことを確認します。実メールでの通し確認は担当者の同意を得て、架空のデータで 1 回だけ実施します。受付 ID は送信サービスの受け付けを表し、受信箱への到達を保証しません。
9. DNS の反映を確認し、旧ホストに依存する別サービスがない場合は移行用のワイルドカードを外します。旧環境へのアクセスがなくなってから、旧デプロイの自動公開を解除し、Apps Script 管理者が古いウェブアプリのデプロイをアーカイブします。以前の公開 URL を知っている人はサイトを経由せず呼び出せるため、フロントエンドからの削除だけでは停止できません。

## シークレットと問い合わせ

| Worker Secret | 設定内容 |
| --- | --- |
| `CONTACT_RECIPIENT` | Cloudflare で確認済みのチームの受信先。表示名を含めない単一のアドレス |
| `CONTACT_SIGNING_KEY` | 暗号学的乱数 32 バイトを小文字 16 進数 64 文字にした値。送信制限用の HMAC に使用 |

シークレットは Worker の設定画面または公式 CLI の `--secrets-file` で登録します。ファイルを使う場合はプロジェクト外にアクセスを限定した一時 JSON ファイルを置き、登録後に消去します。通常の再デプロイでは再生成しません。公開コード、Git、ログ、コマンド引数に秘密の値を含めないでください。受信者の変更時には新しいアドレスの確認を先に済ませます。

- `/api/contact` は正規サイトから同一オリジンで送られた 12 KiB 以内の JSON を検証します。差出人は固定です。入力されたアドレスは返信先と本文にだけ使います。返信時は送信者本人のアドレスか確認してください。
- ゾーンの [レート制限](https://developers.cloudflare.com/waf/rate-limiting-rules/) `limit_contact_kikyono` は `(http.request.uri.path eq "/api/contact")` だけに適用します。Cloudflare の拠点と IP アドレスごとに 10 秒間で 10 回を超えるリクエストを検出したら、10 秒間ブロックします。入力エラーや GET も対象です。この設定と転送は Worker の再デプロイでは変更されません。
- 正しい入力形式での送信に対しては、Worker 側でさらに制限を設けます。拠点ごとの事前制限は同じ接続元から 60 秒に 8 回です。共有の上限は 10 分間で同じメールアドレスから 3 件、同じ接続元から 5 件、全体で 10 件、直近 24 時間で 50 件です。同じ内容の再送も 10 分間抑止します。
- 制限用の識別値は 10 分後、時刻は 24 時間後に期限切れになり、次のアラームまたは送信時に破棄します。通知失敗時にも送信枠は残ります。受信メールの保管期限と閲覧権限はチームで管理してください。
- `429` は送信回数超過または重複、`503` は設定または制限処理の問題、`502` はメール受け付け未確認です。本文をログに記録せず、受付状況を確認してから再送します。

## 公開後の点検

- `npm run verify:zone` は公式 CLI でゾーン側の設定を読み取り、この手順書の構成と合わなければ終了コード 1 を返します。対象アカウントでログインし、設定の読み取り権限がある端末で実行します。秘密の値や実際のメール受信までは検証しません。
- `npm run verify:live` はメールを一切送信しません。HTTPS、ブラウザ向け HTML、全公開ファイルの整合性、セキュリティヘッダー、音声の一部取得、API の応答、両ホストの転送を検証します。
- DNS は両方の権威サーバーと複数の公開リゾルバーで NS・A・AAAA を確認します。Vercel での登録・自動更新はそのまま維持します。DNSSEC は登録元で親ゾーンに DS を公開できることを確認してから設定します。
- メール送信ドメインのステータスは `ready`、DNS の不足・競合は 0 件が正常です。宛先の確認状態も調べます。ログやテスト結果に実際の問い合わせ内容や宛先を含めないでください。

## 旧環境の停止

- 旧サイトは Vercel プロジェクト `kikyono` です。Git の連携先が `Kazuglobal/kikyono` であることを確認します。ローカルに残った別名のプロジェクト情報をそのまま使用しないでください。
- 複数の公開 DNS が新しい配信先を返し、旧キャッシュの有効期間が過ぎたことを確認します。旧サイトのリンクと利用者への影響を確認してから、対象プロジェクトだけの [Git 連携](https://vercel.com/docs/git/vercel-for-github)を解除し、[Pause Project](https://vercel.com/docs/projects/managing-projects) を使用します。停止中の Vercel 側の公開 URL には 503 が返ります。プロジェクトの削除やドメインの解約は行いません。
- 旧フォームは Apps Script の「桔梗野バイオレッツお問い合わせファーム」です。旧版の `gasEndpoint` とデプロイ管理画面のウェブアプリ URL が一致するものだけを対象にします。ローカルに退避した `.clasp.json` の指定だけで操作しないでください。旧フォームが不要になったら、コードや履歴を残したまま該当の[公開デプロイをアーカイブ](https://developers.google.com/apps-script/concepts/deployments#archive_a_versioned_deployment)します。

## 復旧

アプリの不具合なら Cloudflare で本番用の動作確認済みバージョンに戻します。`workers.dev` での確認専用版は選ばず、ルート、送信設定、Durable Object の互換性を確認します。対象バージョンのソースで再ビルドし、`npm run verify:zone` と `npm run verify:live` を実行します。

初回移行で旧サイトへの復帰が必要なら、旧環境のサービスとフォームの両方が利用可能か確認します。旧サーバーを使う場合、既存の `AAAA` からプロキシを外すだけでは復旧できません。旧環境の指示する正しい接続先に一時的に切り替え、該当の Worker ルートを通さずに配信できることを確認します。メールや証明書関連のレコードは維持し、反映後に HTTPS と問い合わせ先を再確認してください。

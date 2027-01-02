# Queria Company Resolver

企業名と任意の住所から、国税庁の法人番号を照合する API です。日本語名は「法人名寄せ API」です。法人番号とあわせて、本店所在地の全国地方公共団体コードを返します。

このリポジトリは、Queria が運用する API（company-resolver.queria.io）のソースです。自分の Cloudflare アカウントで同じ API を動かすこともできます（[セルフホスト](#セルフホスト)）。

開発中です。照合の規則と応答の形は [DESIGN.md](DESIGN.md) にあります。

[照合精度の測り方](BENCHMARK.md#自動転記の前に確認すること)では、正解が分かる法人ごとに、照合できた割合とそのうち正しかった割合を別々に確認します。

## 何を返すか

- 法人番号・現在の商号・本店所在地
- 本店所在地の全国地方公共団体コード（`local_government_code`）
- 候補ごとの根拠。入力のどの項目が、どの値と、どのように一致したか（完全一致・正規化後の一致・旧商号との一致・編集距離・不一致）
- 法人の状態（存続・登記記録の閉鎖）と、閉鎖日、合併で解散した法人の承継先の法人番号。閉鎖した法人は、商号が入力と同じときだけ候補に入り、`status` は `matched` にならない
- 適格請求書発行事業者の登録番号と状態（登録中・失効・取消）と、その日付

完全に一致しない入力（誤字・略称・表記ゆれ）でも、近い候補を根拠つきで返す。1 件に絞れたときだけ `status` を `matched` にする。
通常の候補は、商号の一致や近さ、旧商号との一致、市区町村、法人格を合わせて並べる。

商号の途中までの入力（「トヨタ自」「とよた」）から、前方一致する法人の候補を返す API もある。入力フォームで企業名を補完し、選んだ法人の法人番号と所在地を入れる用途に使える。

証券コード（日本）かティッカー（米国）から、会社の ID（日本は法人番号、米国は SEC の CIK）を返す API もある（`/v1/securities/{code}?country=JP|US`）。

10 万行までの CSV は、ジョブとして非同期に照合し、入力の列に法人番号と照合の結果を追加した CSV を返す。

## 法人の変更を受け取る

[変更通知の実行例](examples/company-watch/)では、法人番号の一覧を手元に置いたまま、公開データの更新で変わった商号や所在地、閉鎖、承継先を確認できます。介護・障害福祉の事業所では、公表された運営法人番号の変化も確認できます。必要に応じて自分の HTTPS サーバーに通知できます。

## API の応答

`GET /v1/forward` と `GET /v1/autocomplete` は候補を `results` に返します。`limit` の既定は 10 件、上限は 20 件です。

`GET /v1/forward` の `address` が本店の住所か事業所の住所か分かっているときは、`address_kind` で指定できます。変わるのは `status` だけで、候補の並び順は同じです。

- `headquarters`（本店）: 町字が違い、同じ都道府県のほかの市区町村に同じ商号の法人があっても、`matched` にします
- `site`（支店・事業所）: 同じ商号の法人が全国に 1 件だけで、市区町村も一致するときだけ `matched` にし、ほかは `candidates` にします
- 指定しないとき: 本店か事業所か分からない住所として照合します

`/v1/forward/batch` の POST では問い合わせごとに、GET と `/v1/jobs` では全件に 1 つを指定します。

`/v1/forward/batch` は、入力と同じ順に単件の正引きと同じ応答を `results` に並べます。1 回の照合で使う CPU 時間と GET の URL の長さを抑えるため、GET・POST ともに上限は 20 件です。

JSON の出典は本文の `source` にあり、索引のバージョンは `source.version` で確認できます。CSV の結果では `X-Data-Version` ヘッダーで確認できます。未定義のクエリパラメータや POST の JSON のキーを指定すると、入れ子のキーも含めて HTTP 400（`invalid_request`）を返します。

## CSV の照合結果

企業名と住所にはそれぞれ異なる空でない列名を使います。照合に使う列名が重複する場合や、データ行の列数が見出しより多い場合は 400 を返します。末尾の列が足りない場合は空欄で補います。

`POST /v1/jobs` で作成したジョブの結果を `GET /v1/jobs/{id}/result` で取得できます。末尾に追加した `status` が `matched` なら、照合規則で1社に絞れたことを表します。同名の法人や移転、旧商号などで、意図した取引先と異なることがあります。台帳を更新する前に、元の商号、本店所在地、既に確認した法人番号と突き合わせてください。照合精度を自分の正解付き台帳で検証するまでは、担当者が確認した行だけを転記してください。

| status | legal_entity_number | candidate_legal_entity_number | 処理 |
|---|---|---|---|
| matched | 照合した法人番号 | 空欄 | 商号や住所が元の取引先と一致するか確認します |
| ambiguous、candidates | 空欄 | 先頭候補の法人番号 | 候補を確認します。閉鎖法人の承継先も自動転記しません |
| not_found、invalid、error | 空欄 | 空欄 | 順に、該当なし、入力不備、処理失敗を表します |

従来の結果15列に、`status` と `same_name_count` を除く13列の先頭に `candidate_` を付けた列を同じ順で追加します。未確定の行では、名称・住所・インボイス情報なども候補列だけに入ります。候補を比較するには、元の企業名と住所を `/v1/forward` に渡します。

取り込み処理で列数を固定している場合は、結果を28列に変更してください。入力に同名の列があるときも元の列を残すので、今回の結果は末尾28列から読みます。変更前に受け付けたジョブは期限まで従来の15列を返し、未確定の行にも先頭候補の法人番号が入ります。

## 使うデータ

公開・再配布・商用利用が可能な公的データだけを使う。インボイスの登録状況には、全件データの後に取り込んだ国税庁の差分も反映する。

- 国税庁 法人番号公表サイトの全件データと差分データ（商号・所在地・フリガナ・変更履歴）
- 国税庁 適格請求書発行事業者公表サイトの全件データ（法人の登録番号・登録年月日・失効年月日・取消年月日）
- 金融庁 EDINET コードリスト（提出者の法人番号・資本金・証券コード。候補の検索の並べ方と証券コードの引き当てに使う）
- 米国証券取引委員会（SEC）の会社とティッカーの一覧（ティッカーから CIK を検索する）

## セルフホスト

自分の Cloudflare アカウントの Worker として、同じ API を動かせます。API は、自分の R2 バケットにコピーしたデータを読みます。data.queria.io から取るのはコピーするときだけで、API を呼ぶたびには取りません。Node.js・pnpm・[uv](https://docs.astral.sh/uv/) を使います。

```bash
cd worker
pnpm install
pnpm exec cf auth login
pnpm exec cf r2 buckets create --name company-resolver-data
pnpm exec cf r2 buckets create --name company-resolver-jobs
pnpm exec cf queues create --queue-name company-resolver-jobs
pnpm exec cf queues create --queue-name company-resolver-jobs-dlq
```

R2 の [API トークン](https://developers.cloudflare.com/r2/api/tokens/)（S3 互換）を作り、環境変数に入れます。

```bash
export AWS_ENDPOINT_URL=https://<アカウント ID>.r2.cloudflarestorage.com
export AWS_ACCESS_KEY_ID=…
export AWS_SECRET_ACCESS_KEY=…
```

索引をコピーして、デプロイします。

```bash
pnpm mirror       # 証券コードの表を含むデータセットを data.queria.io から自分のバケットにコピーする
pnpm build:data   # worker/README.md の公開版取得用の認証を設定し、正引きと逆引きの索引を public/data/ に置く（約 1.8 GB、数十分かかる）
pnpm self-host
```

`https://company-resolver.<アカウントのサブドメイン>.workers.dev` で API が動きます。設定は [`worker/cloudflare.config.ts`](worker/cloudflare.config.ts) の `self-host` にあります。`company-resolver-jobs` のバケットとキューは、大きな CSV の照合（`/v1/jobs`）が使います。

- `pnpm mirror` は、`https://data.queria.io/datasets/queria/company_resolver/` の今のバージョンを `worker/mirror/` に写してから `s3://company-resolver-data/datasets/queria/company_resolver/` にコピーします。data.queria.io への要求は 1 分に 240 回までに間引くので、トークンなしの上限（IP アドレスごとに 1 分 300 回）の中でコピーできます。バケット名を変えるときは `R2_BUCKET` に入れ、`worker/cloudflare.config.ts` の `self-host` の R2 バケット名も合わせます
- `pnpm build:data` も data.queria.io を読みます。読むのはビルドのときだけで、API の呼び出しでは読みません。`pnpm mirror` と同じバージョンの索引を使うので、続けて実行します
- Queria のデータは毎日更新されます。最新のデータにするのは必要なときだけで構いません。そのときは `pnpm mirror`、`pnpm build:data`、`pnpm self-host` をもう一度実行します。コピー済みのファイルは飛ばすので、`pnpm mirror` は新しいファイルだけをコピーします。前のバージョンだけが使うファイルはバケットに残ります
- データの更新は自分で行います。その代わり、API の呼び出しに Queria への依存も料金もありません
- API キーの照合は行いません。回数の上限は一括照合（`/v1/forward/batch`）と CSV の照合（`/v1/jobs`）の IP ごとの上限だけです。外に公開するときは、Cloudflare の WAF のレート制限などで上限をかけます

## 開発

テストの実行、手元で API を動かす方法、開発への参加の手順は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## ライセンス

ライセンスは [FSL-1.1-MIT](LICENSE.md) です。自分や自社のために使う・動かす・直すのは自由で、同じものを他社向けのサービスとして提供することだけを禁じます。各バージョンは公開から 2 年たつと MIT License になります。

[Python で住所・法人を一括照合し、失敗した行から再開する例](examples/forward/)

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

同じ商号の閉鎖法人があり、その承継先番号が存続法人の番号と一致するか、閉鎖法人の市区町村と町字が入力と一致する場合、存続法人が 1 件でも自動確定を保留します。先頭が存続法人で `status` が `candidates` なら、先頭の番号を自動転記しないでください。候補が 1 件に制限されていても判定は同じです。候補を複数取得し、閉鎖した法人の `legal_entity_number`、`close_date`、`successor_legal_entity_number` を分けて確認します。承継先が空欄の場合は住所や商号から推測しません。閉鎖法人の市区町村が違っても、同じ商号の本体・法人格で承継先番号が一致すれば保留します。商号の変更など、すべての承継を検出できるわけではありません。

商号・市区町村が同じで町字の違う閉鎖法人は、確認用に最大 1 件を他市区町村の候補より前に返します。この場合は先頭の判定を維持します。候補の並びだけから承継関係を判断しないでください。

正引きと前方一致では、商号の先頭の略記を次のように揃えます。

| 略記 | 照合に使う表記 |
| --- | --- |
| （医） | 医療法人 |
| （医社） | 医療法人社団 |
| （医財） | 医療法人財団 |
| （学） | 学校法人 |
| （福）（社福） | 社会福祉法人 |
| （一社） | 一般社団法人 |
| （一財） | 一般財団法人 |
| （公財） | 公益財団法人 |

これらの略記は、略記だけの入力や会社の法人格を含む入力では展開しません。（社）（財）のように法人の種類を特定できない略記も展開しません。「NPO法人」と「特定非営利活動法人」はそれぞれ登記に使われているので区別します。

法人格を省略したとき、先頭の会社の町字が異なり、社会福祉法人など別の法人格を除いた名称と町字が合う候補が見つかると、照合を保留します。2 件以上を取得し、正式な商号と住所を確認してください。

過去に別の法人が同じ商号の本体・法人格と市区町村を使っていたために確定を保留した場合は、応答に `historical_conflict: true` が付きます。入力の住所から市区町村を判別できる場合に確認します。商号を引き継いでも法人番号は変わることがあります。この項目は合併や承継の証明には使えません。契約書の法人番号と契約時点の履歴を確認してください。

完全に一致しない入力（誤字・略称・表記ゆれ）でも、近い候補を根拠つきで返す。1 件に絞れたときだけ `status` を `matched` にする。
通常の候補は、商号の一致や近さ、旧商号との一致、市区町村、法人格を合わせて並べる。

会社名の後に支店・支社・営業所・事業所・出張所・工場の名前が続くとき、会社名に法人格があれば、その法人格と現在の商号が合う会社を `evidence.name: "parent"` の候補として返すことがあります。支店などの所属は名称からの推定です。本店と市区町村が同じでも、この推定で `matched` にはしません。

商号の途中までの入力（「トヨタ自」「とよた」）から、前方一致する法人の候補を返す API もある。入力フォームで企業名を補完し、選んだ法人の法人番号と所在地を入れる用途に使える。

証券コード（日本）かティッカー（米国）から、会社の ID（日本は法人番号、米国は SEC の CIK）を返す API もある（`/v1/securities/{code}?country=JP|US`）。

10 万行までの CSV は、ジョブとして非同期に照合し、入力の列に法人番号と照合の結果を追加した CSV を返す。

## 法人の変更を受け取る

[変更通知の実行例](examples/company-watch/)では、法人番号の一覧を手元に置いたまま、公開データの更新で変わった商号や所在地、閉鎖、承継先を確認できます。介護・障害福祉の事業所では、公表された運営法人番号の変化も確認できます。必要に応じて自分の HTTPS サーバーに通知できます。

## API の応答

`GET /v1/forward` と `GET /v1/autocomplete` は候補を `results` に返します。`limit` の既定は 10 件、上限は 20 件です。

`GET /v1/forward` の `address` が本店の住所か事業所の住所か分かっているときは、`address_kind` で指定できます。

住所が都道府県名だけの場合、同点の同名候補ではその都道府県に本店がある法人を優先します。市区町村の一致は `missing` のままで、全国の同名法人から県内の 1 件を自動確定することはありません。`address_kind=site` の場合はこの並べ替えをしません。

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

## 事業所番号から運営法人の候補を調べる

介護・障害福祉の事業所を一括で照合するときは、`worker/` で手元の法人名索引と運営法人の履歴を使えます。

1. [開発手順](CONTRIBUTING.md)の `pnpm install` と `pnpm build:data` で依存関係と法人名索引を用意します。
2. [事業所と運営法人の履歴](https://github.com/queria-io/dataset-mhlw/pull/67)の `mhlw.long_term_care.establishment_operators` または `mhlw.disability_welfare.establishment_operators` を全列、時点ごとに全事業所を含む Parquet として用意します。複数のファイルに分かれている場合は、同じ表の全ファイルを指すパターンを引用符で囲んで指定します。
3. 入力の JSONL に原票のサービスコード、事業所番号、照合日、事業所名、事業所住所を記載します。番号には先頭のゼロや英字があるので文字列で渡します。

```json
{"service_code":"65","establishment_number":"0123456789","as_of":"2026-09-30","name":"○○事業所","address":"○○市中央"}
```

```sh
pnpm --silent match:sites operators.parquet sites.jsonl public > candidates.jsonl
```

結果の `candidates` は法人番号を最大5件含みます。`relation` は原票を確認した時点と根拠、`name_search` は事業所名で照合した結果です。後者の `matched` はその名称での照合結果です。運営法人は自動確定しません。`conflict` が真なら台帳の候補と名称の確定先が異なります。原票で運営主体と時点を確認してください。

`relation.observed_dates` は同じ法人番号を確認した連続する公表日を新しい順に並べています。`next_check_on` は次に確認すべき日です。運営の開始日・終了日や公表日の間の継続は分かりません。結果を再利用するときは `attribution` の出典・加工表示と利用条件も引き継いでください。

### HTTP と CSV で照合する

[Worker の準備](worker/README.md#運営法人の履歴を用意する)後、`GET /v1/establishments/resolve` に上記5項目をクエリで1回ずつ指定します。応答の `operator_version` は履歴のバージョンです。照合日は必須です。入力を URL に残したくない場合はローカル処理を利用してください。

`POST /v1/jobs?mode=site` には同じ5項目を見出しにした CSV を送ります。結果は候補の先頭、名称検索の先頭、照合の根拠、競合の有無を別々の列で返します。番号は文字列として読み込んでください。入力不備は行ごとに `invalid` になります。通常のジョブと同じ方法で結果を取得できます。

## 開発

テストの実行、手元で API を動かす方法、開発への参加の手順は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## ライセンス

ライセンスは [FSL-1.1-MIT](LICENSE.md) です。自分や自社のために使う・動かす・直すのは自由で、同じものを他社向けのサービスとして提供することだけを禁じます。各バージョンは公開から 2 年たつと MIT License になります。

### 主な台帳で運営法人を確認できないとき

- `municipal` は、介護の主な台帳に掲載がなく、[自治体の資料](worker/README.md#複数地域と同名法人を照合する)で事業所番号・名称・サービスが一致した場合の候補です。主な台帳より新しく照合日までに公表された資料を、次の確認日まで使います。`owner_basis` は記載番号と商号の照合（reported_number）、商号が一意（unique_name）、同名法人のうち本店の市区町村が一致（same_city）を区別します。
- `notice_review` は、当該サービスの公示により台帳から法人を補わなかったことを示します。廃止・休止と同日競合を保留し、指定・再開後は有効な公表行を確認できるまで運営法人を引き継ぎません。名称検索の結果には以前の法人も含まれ得ます。`notice_action`、異動日（effective_on）、公表日（published_on）、原典を確認してください。
- `related_service` は同じ制度・時点・事業所番号の別サービスで、法人番号がすべて有効かつ一意で、名称か住所が一致した場合の候補です。参照したサービスは HTTP では relation.supporting_service_code、CSV では supporting_service_code で確認できます。
- municipal と related_service の推定は、運営法人の確定や法人番号の変更通知には使いません。法人番号が競合する場合は補完を見送ります。

[Python で住所・法人を一括照合し、失敗した行から再開する例](examples/forward/)

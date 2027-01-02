# Queria Company Resolver

企業名・住所・電話番号・URL から、国税庁の法人番号を照合する API です。日本語名は「法人名寄せ API」です。法人番号とあわせて、本店所在地の地域コード（市区町村コード・町字 ID・国勢調査の小地域コード）を返します。

このリポジトリは、Queria が運用する API（company-resolver.queria.io）のソースです。自分の Cloudflare アカウントで同じ API を動かすこともできます（[セルフホスト](#セルフホスト)）。

開発中です。照合の規則と応答の形は [DESIGN.md](DESIGN.md) にあります。

## 何を返すか

- 法人番号・現在の商号・本店所在地
- 本店所在地の地域コード。[Queria Geocoder](https://github.com/queria-io/geocoder) で変換する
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

## API の応答

`GET /v1/forward` と `GET /v1/autocomplete` は候補を `results` に返します。`limit` の既定は 10 件、上限は 20 件です。

`GET /v1/forward` の `address` が本店の住所か事業所の住所か分かっているときは、`address_kind` で指定できます。変わるのは `status` だけで、候補の並び順は同じです。

- `headquarters`（本店）: 町字が違い、同じ都道府県のほかの市区町村に同じ商号の法人があっても、`matched` にします
- `site`（支店・事業所）: 同じ商号の法人が全国に 1 件だけで、市区町村も一致するときだけ `matched` にし、ほかは `candidates` にします
- 指定しないとき: 本店か事業所か分からない住所として照合します

`/v1/forward/batch` の POST では問い合わせごとに、GET と `/v1/jobs` では全件に 1 つを指定します。

`/v1/forward/batch` は、入力と同じ順に単件の正引きと同じ応答を `results` に並べます。1 回の照合で使う CPU 時間と GET の URL の長さを抑えるため、GET・POST ともに上限は 20 件です。

JSON の出典は本文の `source` にあり、索引のバージョンは `source.version` で確認できます。CSV の結果では `X-Data-Version` ヘッダーで確認できます。未定義のクエリパラメータや POST の JSON のキーを指定すると、入れ子のキーも含めて HTTP 400（`invalid_request`）を返します。

## 使うデータ

公開・再配布・商用利用が可能な公的データだけを使う。

- 国税庁 法人番号公表サイトの全件データと差分データ（商号・所在地・フリガナ・変更履歴）
- 国税庁 適格請求書発行事業者公表サイトの全件データ（法人の登録番号・登録年月日・失効年月日・取消年月日）
- 金融庁 EDINET の有価証券報告書（本店の電話番号）
- 金融庁 EDINET コードリスト（提出者の法人番号・資本金・証券コード。候補の検索の並べ方と証券コードの引き当てに使う）
- 米国証券取引委員会（SEC）の会社とティッカーの一覧（ティッカーから CIK を検索する）
- 経済産業省 gBizINFO（企業の URL）
- 総務省 市外局番の一覧（電話番号から地域を絞り込む）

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

住所が都道府県名だけの場合、同点の同名候補ではその都道府県に本店がある法人を優先します。市区町村の一致は `missing` のままで、全国の同名法人から県内の 1 件を自動確定することはありません。`address_kind=site` の場合はこの並べ替えをしません。

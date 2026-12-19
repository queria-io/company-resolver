# Worker

法人名寄せ API（https://company-resolver.queria.io）。Cloudflare Workers で動く。正引きの索引は Worker と一緒にデプロイする静的アセットに、逆引きの索引は Queria のデータセット queria/company_resolver の Parquet を data.queria.io から読む（どちらも Queria のデータセットから作る）。照合の規則は [../DESIGN.md](../DESIGN.md)。

正引きは企業名（と住所）から法人番号の候補を返す。

```
GET /v1/forward?name=株式会社クエリア&address=東京都千代田区紀尾井町1-3&limit=5
```

`name` と `address` は 200 文字まで。応答は `status`（`matched` / `ambiguous` / `candidates` / `not_found`）、`same_name_count`、`candidates`（法人番号・商号・都道府県・市区町村・`evidence`。旧商号と照合した候補は、その旧商号の `former_name` も）。ヘッダーの `X-Data-Version` はデプロイした索引のバージョン（データセットのバージョンの ID）、`X-Asset-Reads`・`X-Asset-Bytes` はその問い合わせで読んだ索引のファイルの数とバイト数。

複数の企業をまとめて照合するときは、1 回に 20 件までを `POST /v1/forward/batch` に渡す。応答の `results` は、`queries` と同じ順に、1 件ずつの正引きと同じ形の応答を並べたもの。IP ごとに 1 分 10 回まで（`BATCH_LIMITER`）。

```
POST /v1/forward/batch
{"queries": [{"name": "株式会社クエリア", "address": "東京都千代田区"}, {"name": "クエリア商事株式会社", "limit": 3}]}
```

逆引きは法人番号から、その法人の今の状態を返す。商号・フリガナ・法人種別・郵便番号（`postal_code`）・所在地・local_government_code・法人番号の指定年月日に加え、`status`（`active` / `closed`）、閉鎖日と閉鎖の事由、合併の承継先の法人番号、旧商号（`former_names`）と旧所在地（`former_addresses`）、適格請求書発行事業者の登録（`invoice`）を返す。閉鎖した法人も引ける。無ければ 404。旧商号と旧所在地は、法人番号のデータセットが変更履歴を持つ分だけ入る。

`invoice` は登録番号（`registration_number`）、状態（`status`: `registered` 登録中・`scheduled` 登録の日が未到来・`expired` 失効・`revoked` 取消）、登録年月日・失効年月日・取消年月日と、状態の時点（`as_of`、国税庁の全件データの作成日）。登録したことのない法人は `null`。

```
GET /v1/reverse?legal_entity_number=1180301018771
```

ヘッダーの `X-R2-Reads`・`X-R2-Bytes` は、その問い合わせで R2 から読んだ回数とバイト数。

候補の検索は商号の途中までの入力から、前方一致する現存の法人を返す。平仮名・片仮名のフリガナでも引ける。`limit` は 1〜20（既定 10）。応答の `candidates` は法人番号・商号・フリガナ・都道府県・市区町村・丁目番地等（`street_number`）・local_government_code と `evidence`（`{"name": "exact" | "prefix"}` か `{"furigana": ...}`）。前方一致する法人が `limit` に足りなければ、正引きの候補で埋める（`evidence.name` は正引きの値、フリガナと丁目番地等は `null`、旧商号と照合した候補は `former_name`）。並べ方は ../DESIGN.md の「候補の検索」。

```
GET /v1/autocomplete?name=クエリア&limit=10
```

大きな CSV（10 万行まで）は、ジョブとして非同期に照合する。本文に見出しの行のある CSV（50 MB まで、超えると 413）を渡すと、ジョブの ID と進捗を返す。企業名の列は `name_column`（既定 `name`）、住所の列は `address_column`（既定は見出しに `address` があればその列）、文字コードは `encoding`（`utf-8` か `shift_jis`）。IP ごとに 1 分 2 回まで（`JOB_LIMITER`、見出しの列の誤りで 400 になった要求は数えない）。

```
POST /v1/jobs?name_column=会社名&address_column=所在地&encoding=shift_jis   (本文に CSV)
GET  /v1/jobs/{id}          # status（running / done）・rows・processed_rows・expires_at
GET  /v1/jobs/{id}/result   # 照合を終えたら、入力の列の後ろに legal_entity_number・status・same_name_count・resolved_name・postal_code・prefecture・city・street_number・local_government_code・name_evidence・invoice_registration_number・invoice_status を追加した CSV（UTF-8、BOM 付き）。postal_code・street_number・invoice_* は候補の 1 位の法人を逆引きした値
```

結果の列は、1 件ずつの正引き（`limit=1`）の `status` と 1 位の候補。企業名が空の行と、企業名か住所が 200 文字を超える行は `status` が `invalid`、何度処理しても失敗した行は `error`。入力と結果は R2（`JOBS`）に置き、7 日で消す。CSV は 1,000 行か 4 MiB のどちらかに達するごとにセグメントに分割して R2 に置き、セグメントごとのメッセージをキュー（`JOB_QUEUE`）に積む。同じ Worker の `queue` が、セグメントを 20 行ずつのチャンクのメッセージに展開し、1 チャンクずつ正引きする。セグメントのチャンクがすべて終わると、結果のセグメントに連結する。3 回再試行しても失敗したメッセージは dead letter のキュー（`company-resolver-jobs-dlq`）に移り、その consumer がメッセージの行を `error` にして置く。dead letter のキューの処理は 60 秒おきに 100 回までやり直す（`src/jobs.ts`）。

`/v1/*` は API キーを照合してから処理する（`@queria-io/api-kit`）。キーは `Authorization: Bearer` で受け（`key` のクエリは Origin を登録したブラウザ用のキーだけ）、照合と回数の上限は queria.io の照合の Worker（`queria-api-keys`）を service binding（`KEYS`）で呼んで決める。無料のキーは 1 分 300 回・1 日 5 万回、Pro のキーは 1 分 3,000 回。キーが無いか無効なときは 401、止めたキーと登録していない Origin は 403、上限を超えると 429 で、どれも索引を読む前に返す。`POST /v1/jobs` は Pro のキーだけが使え、ほかのキーは 403（`pro_required`）。`KEYS` が無いとき（セルフホスト・`pnpm dev`）は照合せず、`POST /v1/jobs` も通す。試験はすべての呼び出しを Pro のキーとして通す（`vitest.config.ts`）。`BATCH_LIMITER` と `JOB_LIMITER` は上の上限とは別に IP ごとに数える（`cloudflare.config.ts` の `BATCH_LIMITER`・`JOB_LIMITER`）。

どの応答も、本文の `source` に出典を付ける（`dataset`・`version`・`attribution`）。`version` は結果に使った索引のバージョン（データセットのバージョンの ID）、`attribution` は出典と加工した旨の表示で、結果を公開するときは一緒に表示する。ジョブの結果の CSV では、ヘッダーの `X-Data-Version` と `X-Attribution`（URL エンコード）に出す。

エラーは `{"error": {"code": "...", "message": "..."}}` で返す。`code` は `invalid_request`（400）・`not_found`（404、無いパスも）・`job_running`（409）・`payload_too_large`（413）・`rate_limited`（429）・`internal`（500）。メッセージは英語。

仕様書は `/openapi.json`、人が読む形は `/docs`（`/` は `/docs` へ転送する）。中身は `src/openapi.ts` に書き、`test/api.test.ts` が経路と仕様書のパスがそろっていることを確認する。

## API の互換性

API のバージョンは仕様書の `info.version`（今は `0.1.0`）。セマンティックバージョニングで付け、1.0.0 より前は互換性を約束しない。応答の項目・エラーの形・`code` の意味を変えるときは、1.0.0 より前でも [GitHub Releases](https://github.com/queria-io/company-resolver/releases) に書く。照合の結果は、データの毎日の更新と照合の改善で変わる。

## 索引

リポジトリの直下の dbt のデータセット（Queria の `company_resolver`）。毎日 `.github/workflows/sync.yml` が法人番号のデータセット（`houjin_bangou`）と適格請求書発行事業者のデータセット（`invoice_issuers`、逆引きの `invoice` だけ）、EDINET のデータセット（`edinet`、候補の検索の並べ方に使う提出者と資本金だけ）から作り直す。

### 正引き（静的アセット）

`pnpm build:data`（`scripts/build-data.mjs`）が、FDL の `refs/heads/main` が指すバージョンの `forward` の表を DuckDB で読み、`shard` などの列でファイルに分けて `public/data/` に置き、Worker と一緒にデプロイする。静的アセットはファイルを丸ごとしか読めないので、1 件の検索で読むファイルを小さくするために分ける。dbt の表は分けずに書く（毎日の Sync で上げるファイルを少なくする）。置き場所は列の値で決まる（Worker は目録を読まずにパスを組み立てる）。`exact_names`・`grams`・`rare_postings` の `shard` は `build-data.mjs` が作る（文字のコードポイントを先頭から `h = (h * 131 + コードポイント) % n` で畳んだ値。`src/normalize.ts` の `shardOf` と同じ）。

この3表の名前・分割キー・分割数は、生成側と Worker が共通で読む [src/forward-shards.json](src/forward-shards.json) で指定する。分割数を変えたら索引とテスト用のファイルを作り直す。係数 `factor` は入力補完と町字の番号にも使うため、`../models/names/mart/company_names.py` の `town_of` と揃える。`common_postings` の市区町村の区分数は `../dbt_project.yml` と `src/forward.ts` で揃える。

| 表 | 置き場所 | 中身 |
|---|---|---|
| `exact_names` | `data/exact_names/{shard}.parquet` | 商号の本体ごとの法人（商号・法人格・local_government_code・町字の番号）。旧商号の本体の行も持つ（`former` が旧商号）。8,192 個 |
| `grams` | `data/grams/{shard}.parquet` | bigram ごとの出現する法人の数（df）・IDF・共通の bigram の番号（`common_id`）。1,024 個 |
| `rare_postings` | `data/rare_postings/{shard}.parquet` | 出現する法人が 10,000 以下の bigram ごとの法人（商号・法人格・local_government_code・町字の番号・旧商号つき）。8,192 個 |
| `common_postings` | `data/common_postings/{common_id}/{bucket}.parquet` | 出現する法人が 10,000 を超える bigram ごとの法人。`bucket` は local_government_code を 64 で割った余り |
| `cities` | `data/cities.parquet` | 市区町村の local_government_code・都道府県名・市区町村名。Worker は isolate の中で 1 回だけ読む |
| `autocomplete_dense_prefixes` | `data/autocomplete_dense_prefixes.parquet` | 候補の検索で、前方一致する法人が 256 社を超える接頭辞。isolate の中で 1 回だけ読む |
| `autocomplete_top_candidates` | `data/autocomplete_top_candidates/{shard}.parquet` | `autocomplete_dense_prefixes` の接頭辞ごとの、短い順の上位 20 社と提出者の資本金の大きい順の上位 20 社。1,024 個 |
| `autocomplete_leaf_candidates` | `data/autocomplete_leaf_candidates/{shard}.parquet` | それ以外の接頭辞（leaf）ごとの、前方一致する文字列と法人。8,192 個 |
| `public_bodies` | `data/public_bodies.parquet` | 国の機関と地方公共団体（法人種別 101・201）。部局の名前を親の機関に照合するのに使う。isolate の中で 1 回だけ読む |

正引きは、まず `exact_names` のファイルを 1 つ読み、商号と法人格（住所があれば市区町村も）が一致する法人が 1 件だけなら答える。決まらないときだけ、入力の bigram の `grams` のファイルを読んで出現する法人が少ない 8 個を選び、出現する法人の合計が 10,000 に収まる bigram は `rare_postings` のファイルで全国の行を、残りは住所の市区町村の行だけを読む（共通の bigram は市区町村の区分のファイル）。共通の bigram を全国で読むと 1 件で数十万行になり、Worker のメモリに収まらないので読まない。商号が同じ法人は `exact_names` の行を全国の候補に加える。まとめて照合するときは、商号が同じ法人の表と bigram の出現数のファイルを 1 回だけ読み、近い商号の検索は 1 件ずつ進める。

データセットの main が進んだら、Worker をビルドし直してデプロイする（下のデプロイ）。

### 逆引き（data.queria.io）

Worker は DuckLake のカタログを読まず、FDL の `refs/heads/main` が指すバージョンの `tables.json` から、`reverse.companies` の Parquet を引き、fdl-js の `readWhere` で直接読む（`src/source.ts`・`src/reverse.ts`・`src/lookup.ts`）。ジョブも結果の郵便番号・丁目番地等・インボイスの列のために、候補の 1 位の法人を同じ方法で引く。読み先は `cloudflare.config.ts` の `DATA_URL` と `DATA_SOURCE`（`datasets/queria/company_resolver/`）。data-gateway へのサービスバインディング（`GATEWAY`、entrypoint は `Internal`）で読む。この入口は同じ Cloudflare アカウントの Worker 用で、トークンなしで公開データを読める。`shard`（法人番号の下 3 桁）ごとにファイルを分け、法人番号の順に並べ、行グループは 2,048 行。逆引きは `company` のフッターと行グループの 2 回読む。フッターは拠点のキャッシュ（Cache API）に置くので、同じ拠点で同じファイルを 2 回目に読むときは行グループの 1 回だけになる。workers.dev では Cache API が効かないので、毎回フッターも読む。

## コマンド

```bash
pnpm build:data  # 正引きの索引を public/data/ に置く (データセットの main から)
pnpm test        # vitest (Workers ランタイム)。索引は test/fixture/ (リポジトリの直下で uv run python worker/test/make-fixture.py)。正引きは test/fixture/assets/ を静的アセットとして読む
pnpm typecheck
pnpm check       # oxlint + oxfmt --check
pnpm tsx bench/run.ts <queries.jsonl>   # 手元の public/data/ で正解率と読んだファイル・処理時間を計測
pnpm tsx bench/ablate.ts <queries.jsonl>...   # 照合の規則を 1 つずつ外して、精度の変わり方を計測 (規則は ../DESIGN.md)
node bench/latency.mjs https://company-resolver.queria.io   # 手元から API の応答時間を計測
```

## デプロイ

Cloudflare の Workers Builds が、`production` ブランチへの push を `pnpm run deploy`（`cf deploy`）で本番（`queria-company-resolver`）に、`main` への push を `pnpm run deploy:stg`（`cf deploy --mode stg`）で stg（`queria-company-resolver-stg`、https://company-resolver.stg.queria.io）にデプロイする。どちらもルートは `worker/` で、ビルドのコマンドは空にしてある。正引きの索引を置く `pnpm build` は deploy のスクリプトの中で走る。プレビューのデプロイはしない。main に入った変更は、main → production の PR を「Create a merge commit」でマージすると本番に出る。

stg は誰でも呼べるが、stg の Queria で発行した API キーが要る。キーは stg の Queria で照合する。索引は本番と同じ data.queria.io のデータセットから作る。`/v1/jobs` のバケットとキューは stg 専用（`queria-company-resolver-jobs-stg`・`company-resolver-jobs-stg`・`company-resolver-jobs-dlq-stg`）。

データセットの main が進んだとき（毎日の Sync）は、`.github/workflows/sync.yml` の `deploy` ジョブが本番のトリガーの deploy hook（シークレット `WORKERS_DEPLOY_HOOK_URL`）を呼び、production をビルドし直して本番にデプロイする。

`/v1/jobs` が使う R2 のバケットとキューは、最初のデプロイの前に作る。入力と結果は R2 のライフサイクルの規則で 7 日後に消す（`src/jobs.ts` の `RETENTION_DAYS` と同じ日数）。

`cf r2 buckets lifecycle replace` はバケットの規則をすべて置き換えるので、バケットを作ったときに入る規則（途中で止まったマルチパートのアップロードを 7 日で中断する）も `RULES` に含める。

```bash
RULES='[{"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}},{"id":"expire-jobs","enabled":true,"conditions":{"prefix":"jobs/"},"deleteObjectsTransition":{"condition":{"type":"Age","maxAge":604800}}}]'

pnpm exec cf r2 buckets create --name queria-company-resolver-jobs
pnpm exec cf queues create --queue-name company-resolver-jobs
pnpm exec cf queues create --queue-name company-resolver-jobs-dlq
pnpm exec cf r2 buckets lifecycle replace queria-company-resolver-jobs --rules "$RULES"

# stg
pnpm exec cf r2 buckets create --name queria-company-resolver-jobs-stg
pnpm exec cf queues create --queue-name company-resolver-jobs-stg
pnpm exec cf queues create --queue-name company-resolver-jobs-dlq-stg
pnpm exec cf r2 buckets lifecycle replace queria-company-resolver-jobs-stg --rules "$RULES"
```

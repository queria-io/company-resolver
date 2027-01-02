# Worker

法人名寄せ API（https://company-resolver.queria.io）。Cloudflare Workers で動く。正引きと逆引きの索引は Worker と一緒にデプロイする静的アセットから、証券コードの表は Queria のデータセット queria/company_resolver の Parquet を data.queria.io から読む（どちらも Queria のデータセットから作る）。照合の規則は [../DESIGN.md](../DESIGN.md)。

正引きは企業名（と住所）から法人番号の候補を返す。

```
GET /v1/forward?name=株式会社クエリア&address=東京都千代田区紀尾井町1-3&limit=5
```

`name` と `address` は 200 文字まで。応答は `status`（`matched` / `ambiguous` / `candidates` / `not_found`）、`same_name_count`、`results`（法人番号・商号・都道府県・市区町村・法人の状態 `status`（`active` / `closed`）・`close_date`・`successor_legal_entity_number`・`evidence`。旧商号と照合した候補は、その旧商号の `former_name` も）。`source.version` は索引のバージョン。ヘッダーの `X-Asset-Reads`・`X-Asset-Bytes` はその問い合わせで読んだ索引のファイルの数とバイト数。

`address_kind` は住所の種類で、`headquarters`（本店）か `site`（支店・事業所）。渡さなければ、どちらか分からない住所として照合する。`status` の決め方だけが変わる（[../DESIGN.md](../DESIGN.md) の `address_kind`）。

複数の企業をまとめて照合するときは、`POST /v1/forward/batch` の `queries` に配列を渡します。1 回の照合で使う CPU 時間と GET の URL の長さを抑えるため、GET・POST ともに上限は 20 件です。応答の `results` には、各入力に対する単件の正引きと同じ応答が入力順に並びます。IP ごとに 1 分 10 回まで（`BATCH_LIMITER`）。

```
POST /v1/forward/batch
{"queries": [{"name": "株式会社クエリア", "address": "東京都千代田区"}, {"name": "クエリア商事株式会社", "limit": 3}]}
```

逆引きは法人番号から、その法人の今の状態を返す。商号・フリガナ・法人種別・郵便番号（`postal_code`）・所在地・local_government_code・法人番号の指定年月日に加え、`status`（`active` / `closed`）、閉鎖日と閉鎖の事由、合併の承継先の法人番号、旧商号（`former_names`）と旧所在地（`former_addresses`）、適格請求書発行事業者の登録（`invoice`）を返す。閉鎖した法人も引ける。無ければ 404。旧商号と旧所在地は、法人番号のデータセットが変更履歴を持つ分だけ入る。

`invoice` は登録番号（`registration_number`）、状態（`status`: `registered` 登録中・`scheduled` 登録の日が未到来・`expired` 失効・`revoked` 取消）、登録年月日・失効年月日・取消年月日と、状態の時点（`as_of`、取り込んだ国税庁データの基準日）。法人番号に対応する登録情報がない場合は `null`。未収録や法人番号を特定できない場合もあるため、`null` から未登録や失効を判定できません。

```
GET /v1/reverse?legal_entity_number=1180301018771
```

ヘッダーの `X-Asset-Reads`・`X-Asset-Bytes` は、その問い合わせで静的アセットから読んだファイルの数とバイト数。

候補の検索は商号の途中までの入力から、前方一致する現存の法人を返す。平仮名・片仮名のフリガナでも引ける。`limit` は 1〜20（既定 10）。応答の `results` は法人番号・商号・フリガナ・都道府県・市区町村・丁目番地等（`street_number`）・local_government_code と `evidence`（`{"name": "exact" | "prefix"}` か `{"furigana": ...}`）。前方一致する法人が `limit` に足りなければ、正引きの候補で埋める（`evidence.name` は正引きの値、フリガナと丁目番地等は `null`、旧商号と照合した候補は `former_name`）。並べ方は ../DESIGN.md の「候補の検索」。

```
GET /v1/autocomplete?name=クエリア&limit=10
```

大きな CSV（10 万行まで）は、ジョブとして非同期に照合する。本文に見出しの行のある CSV（50 MB まで、超えると 413）を渡すと、ジョブの ID と進捗を返す。企業名の列は `name_column`（既定 `name`）、住所の列は `address_column`（既定は見出しに `address` があればその列）、住所の種類は `address_kind`（すべての行に効く）、文字コードは `encoding`（`utf-8` か `shift_jis`）。IP ごとに 1 分 2 回まで（`JOB_LIMITER`、見出しの列の誤りで 400 になった要求は数えない）。

企業名と住所にはそれぞれ異なる空でない列名を使います。照合に使う列名が重複する場合や、データ行の列数が見出しより多い場合は 400 を返します。末尾の列が足りない場合は空欄で補います。

```
POST /v1/jobs?name_column=会社名&address_column=所在地&encoding=shift_jis   (本文に CSV)
GET  /v1/jobs/{id}          # status（running / done / restart_required）・rows・processed_rows・expires_at
GET  /v1/jobs/{id}/result   # 照合を終えたら、入力の列の後ろに legal_entity_number・status・same_name_count・resolved_name・postal_code・prefecture・city・street_number・local_government_code・name_evidence・invoice_registration_number・invoice_status・legal_entity_status・close_date・successor_legal_entity_number の15列と候補13列を追加した CSV（UTF-8、BOM 付き）
```
正引き（`limit=1`）の `status` が `matched` の場合にだけ、法人番号やインボイス情報を通常の列に入れます。`ambiguous` と `candidates` では、先頭候補の情報を `candidate_legal_entity_number` などの候補列に入れます。候補列は上記の15列から `status` と `same_name_count` を除き、同じ順で列名に `candidate_` を付けた13列です。`not_found`、`invalid`、`error` ではどちらの法人情報も空欄です。[列構成の変更と旧ジョブの扱い](../README.md#csv-の照合結果)も確認してください。

企業名が空の行と、企業名か住所が 200 文字を超える行は `status` が `invalid`、何度処理しても失敗した行は `error`。入力と結果は R2（`JOBS`）に置く。結果を取得できるのは作成から 7 日間で、R2 の削除時期は各オブジェクトの書き込み時刻によって異なる。CSV は 1,000 行か 4 MiB のどちらかに達するごとにセグメントに分割して R2 に置き、セグメントごとのメッセージをキュー（`JOB_QUEUE`）に積む。同じ Worker の `queue` が、セグメントを 20 行ずつのチャンクのメッセージに展開し、1 チャンクずつ正引きする。セグメントのチャンクがすべて終わると、結果のセグメントに連結する。3 回再試行しても失敗したメッセージは dead letter のキュー（`company-resolver-jobs-dlq`）に移り、その consumer がメッセージの行を `error` にして置く。dead letter のキューの処理は 60 秒おきに 100 回までやり直す（`src/jobs.ts`）。

`/v1/*` は API キーを照合してから処理する（`src/api/keys.ts`）。キーは `Authorization: Bearer` で受け（`key` のクエリは Origin を登録したブラウザ用のキーだけ）、照合と回数の上限は queria.io の照合の Worker（`queria-api-keys`）を service binding（`KEYS`）で呼んで決める。無料のキーは 1 分 300 回・1 日 5 万回、Pro のキーは 1 分 3,000 回。キーが無いか無効なときは 401、止めたキーと登録していない Origin は 403、上限を超えると 429 で、どれも索引を読む前に返す。`POST /v1/jobs` は Pro のキーだけが使え、ほかのキーは 403（`pro_required`）。`KEYS` が無いとき（セルフホスト・`pnpm dev`）は照合せず、`POST /v1/jobs` も通す。試験はすべての呼び出しを Pro のキーとして通す（`vitest.config.ts`）。`BATCH_LIMITER` と `JOB_LIMITER` は上の上限とは別に IP ごとに数える（`cloudflare.config.ts` の `BATCH_LIMITER`・`JOB_LIMITER`）。

`/v1/reverse` とジョブの状態には法人番号からの逆引きに使った版を `source.reverse_version` に、結果 CSV には `X-Reverse-Data-Version` に出す。ジョブは逆引きの版を記録した結果セグメントがある場合だけ出す。

成功時の JSON は、本文の `source` に出典を付ける（`dataset`・`version`・`attribution`）。`version` は結果に使った索引のバージョン（データセットのバージョンの ID）、`attribution` は出典と加工した旨の表示で、結果を公開するときは一緒に表示する。ジョブの結果の CSV では、ヘッダーの `X-Data-Version` と `X-Attribution`（URL エンコード）に出す。

未定義のクエリパラメータや JSON のキー（`queries` の各要素も含む）を指定すると、400（`invalid_request`）を返します。ブラウザ用の `key` は各 API で、入力セッションの `session` は `GET /v1/autocomplete` で使えます。

照合中に同梱の入力データのバージョンか索引の revision が変わると、保存済みの入力を使い、同じジョブ ID で全行を最初から照合し直す。CSV の再送は不要。再実行中は running のまま processed_rows が 0 に戻ることがある。[取得期限](#csv-の取得期限と削除)は最初の受付から 7 日間で変わらない。完了済みのジョブは作り直さない。

キューと結果は実行ごとに分ける。旧世代の遅延・再配信や DLQ からの処理は新しい結果に含めない。版の変更が続く場合の無限ループを防ぐため、自動再実行は最大 3 回。さらに変更があると restart_required で停止し、結果取得は 409 (job_restart_required) になる。この場合だけ、版が安定してから元の CSV 全体と同じオプションで新しいジョブを作成する。

エラーは `{"error": {"code": "...", "message": "..."}}` で返す。`code` は `invalid_request`（400）・`invalid_key`・`key_expired`（401）・`key_suspended`・`origin_not_allowed`・`api_not_allowed`・`pro_required`（403）・`not_found`（404、無いパスも）・`method_not_allowed`（405）・`job_running`・`job_restart_required`（409）・`payload_too_large`（413）・`rate_limited`・`quota_exceeded`（429）・`internal`（500）。メッセージは英語。

仕様書は `/openapi.json`、人が読む形は `/docs`（`/` は `/docs` へ転送する）。中身は `src/openapi.ts` に書き、`test/api.test.ts` が経路と仕様書のパスがそろっていることを確認する。

## API の互換性

API のバージョンは仕様書の `info.version`（今は `0.1.0`）。セマンティックバージョニングで付け、1.0.0 より前は互換性を約束しない。応答の項目・エラーの形・`code` の意味を変えるときは、1.0.0 より前でも [GitHub Releases](https://github.com/queria-io/company-resolver/releases) に書く。照合の結果は、データの毎日の更新と照合の改善で変わる。

## 索引

リポジトリの直下の dbt のデータセット（Queria の `company_resolver`）。毎日 `.github/workflows/sync.yml` が法人番号のデータセット（`houjin_bangou`）と適格請求書発行事業者のデータセット（`invoice_issuers`、逆引きの `invoice` だけ）、EDINET のデータセット（`edinet`、候補の検索の並べ方に使う提出者と資本金だけ）から作り直す。

### 正引きと逆引き（静的アセット）

[sdb.config.ts](sdb.config.ts) に、入力版の取得方法、検索する表と列、出力先、検索検査をまとめる。`pnpm exec sdb build` が `public/` のファイルと、Worker が読み込む [src/sdb.generated.ts](src/sdb.generated.ts) を作る。生成されたファイルは編集せず、Git に入れる。入力の列や型が変わるとビルドが止まるので、内容を確認してから `pnpm exec sdb build --update` で受け入れる。検索検査の入力例は [scripts/check-search.ts](scripts/check-search.ts) で指定する。

`SDB_FDL_VERSION` に入力の版 ID を指定できる。省略時はビルド開始時に FDL の main を一度解決する。指定版が期限切れ・取り下げの場合は停止する。SDB が読み取り専用でカタログを開く。配布先の上限と列の型を確認し、設定した検索検査が通ってから出力先を切り替える。デプロイは行わない。`pnpm exec sdb build` と `pnpm build:data` は同じ設定を使う。ローカルのカタログと出力先を指定するときは `node scripts/build-data.mjs --catalog <input> <output>` を使う。

[forwardMany](src/forward.ts) は、商号が同じ法人と語の辞書を同時に読み始め、商号が同じ法人だけで確定できない問い合わせについて近い商号を検索する。1 件の候補だけで数 MB に達するため、近い商号の検索は 1 件ずつ行う。先頭の商号の調査は、近い商号の検索と並列で実行する。住所や旧名の扱い、法人の確定と順位付けは Worker で行う。通常のビルドでは比較先にも同じ読み方を使うため、読み方を変えたときは変更前のコードでも別途比較する。

Node 24 と pnpm を使う。SDB は npm の [static-db-builder](https://www.npmjs.com/package/static-db-builder) を使う。正式版の前は互換性が約束されないので、バージョンを固定する。`worker/` で `pnpm install --frozen-lockfile` を実行する。

dbt が正規化した forward.exact_names を入力にする。SDB が文字 bigram、文書頻度、IDF を生成し、地域で分ける語を決める。引く語の選び方と一致度の計算は [src/name-search.ts](src/name-search.ts) にある。1 件で引く語は 8 個まで、全国で探す語の累積文書数の上限は 10,000。同じ値を sdb.config.ts の `access` に渡し、ファイルの分け方を決めるのに使う。所在地が NULL の行は元の列値を保ち、専用区画に置く。

全国版は前回公開した Worker の `/_sdb/data/version.json` と検索で使うファイルだけを取得する。Worker とビルド環境の両方に同じ非公開の `SDB_PUBLISHED_TOKEN` を設定する。既定の接続先は https://company-resolver.queria.io/ 。別環境ではその環境専用のトークンと `SDB_PUBLISHED_ORIGIN` を使う。認証エラーや版の切り替わりはビルド失敗になる。両版とも今回の検索コードで照合するため、データ更新による正当な結果変更も差分になる。

前回の SDB 公開版がないときと、検索の名前、対象の表、SDB の目録の形式のどれかを変えて公開版と比較できないときだけ、`SDB_INITIAL_BUILD=1 pnpm build:data` で候補を作る。初回は候補を検索するが、前回の応答や読取量とは比較できない。初回の設定は永続化しない。

- 通常のビルドは 1 回だけ生成する。配布先の上限は全体で 95,000 ファイル、各 25 MiB。全行照合と 2 回生成による再現性の確認は SDB 側のテストと CI で行う。
- この設定では `check: searchCheck(...)` により、ビルド時に指定の JSONL を使って検索する。`pnpm exec sdb check` で、生成済みの出力に同じ検索を再実行できる。`check` を省略するか `false` にするとビルド時の検索検査は省かれる。fixture 用の `--catalog` は `check: false` で公開先に接続しない。
- `bench` の 117 件で応答の一致を確認する。読取回数・バイト数・段数の合計と p95 が増えた場合は止める。さらに各ファイルの先頭 1 件は読取回数とバイト数の増加を 5% までとし、全検索で段数の増加と読取回数が 2 倍を超える変更を拒む。段数は同時に要求したファイルをまとめて返すテストで数える。
- Worker は version.json の配置と各 Parquet の列をクライアントで照合する。意図的に列を変えた場合は、目録の差分と検索結果を確認する。

Worker は同じ設定で完全一致と語辞書を並列に引き、必要なときだけ転置索引を読む。地域分割した語は地域指定時だけ使う。SDB は Parquet のファイルを、静的アセットでは `data/<ビルドの番号>/parquet/` に、R2 では `builds/<ビルドの番号>/data/parquet/` に置く。下の表の置き場所は、その中の位置。分割数と地域分割した語の番号は `version.json` から読む。配布時は Worker とファイルを同時に更新する。分割数や検索の名前を変更したらテスト用ファイルも作り直す。町字番号を決めるハッシュは Python の town_of と合わせる。

| 表 | 置き場所 | 中身 |
|---|---|---|
| `exact_names.byName` | `parquet/exact_names/byName/{shard}.parquet` | 商号の本体ごとの法人（商号・法人格・local_government_code・町字の番号）。旧商号の本体の行も持つ（`former` が旧商号） |
| `exact_names.byText.terms` | `parquet/exact_names/byText/terms/{shard}.parquet` | bigram ごとの出現する法人の数（df）・IDF |
| `exact_names.byText.rare` | `parquet/exact_names/byText/rare/{shard}.parquet` | 地域分割しない bigram ごとの法人（商号・法人格・local_government_code・町字の番号・旧商号つき） |
| `exact_names.byText.hot` | `parquet/exact_names/byText/hot/{group}/{bucket}.parquet` | 語ごとのファイルが大きく、全国検索の上限も超えた bigram の法人。市区町村コードのハッシュで分割し、未設定は専用区画に置く |
| `closed_names.byName` | `parquet/closed_names/byName/{shard}.parquet` | 商号の本体ごとの閉鎖した法人（商号・法人格・local_government_code・町字の番号・閉鎖日・承継先）。完全一致で決まらないときだけ読む |
| `cities.all` | `parquet/cities/all.parquet` | 市区町村の local_government_code・都道府県名・市区町村名。Worker は isolate の中で 1 回だけ読む |
| `autocomplete_dense_prefixes.all` | `parquet/autocomplete_dense_prefixes/all.parquet` | 候補の検索で、前方一致する法人が 256 社を超える接頭辞。isolate の中で 1 回だけ読む |
| `autocomplete_top_candidates.byPrefix` | `parquet/autocomplete_top_candidates/byPrefix/{shard}.parquet` | `autocomplete_dense_prefixes` の接頭辞ごとの、短い順の上位 20 社と提出者の資本金の大きい順の上位 20 社。分割数は目録を参照 |
| `autocomplete_leaf_candidates.byLeaf` | `parquet/autocomplete_leaf_candidates/byLeaf/{shard}.parquet` | それ以外の接頭辞（leaf）ごとの、前方一致する文字列と法人。分割数は目録を参照 |
| `companies.byNumber` | `parquet/companies/byNumber/{shard}.parquet` | 法人番号ごとの、今の状態・旧商号・旧所在地・適格請求書発行事業者の登録。分割数は目録を参照 |
| `public_bodies.all` | `parquet/public_bodies/all.parquet` | 国の機関と地方公共団体（法人種別 101・201）。部局の名前を親の機関に照合するのに使う。isolate の中で 1 回だけ読む |

補完では、よく使う短い接頭辞で全候補を読まずに済むよう、dbt が接頭辞一覧と順位付き候補、その他の候補を前計算する。Worker の [autocomplete.ts](src/autocomplete.ts) が一覧を読み、接頭辞に応じて上位候補か残りの候補を引く。sdb.config.ts に `all` と `exact` で対応する表と列を指定すると、候補表の分割数は圧縮後の推定容量とファイル枠で決まる。町字番号は `src/normalize.ts` の `townOf` と生成側の式を合わせる。地域の分割に使う Iceberg のハッシュとは独立している。

完全一致で決まらない場合は文書頻度の低い順に最大8語を使い、住所があれば地域の候補も読む。商号が同じ法人は全国の候補に加える。一括照合では完全一致と辞書の読み取りを共有する。全国で探す上限を変えると地域分割する語も変わるため、索引を再生成して読取予算を再確認する。

逆引きは法人番号のハッシュで分けた `companies.byNumber` のファイルを 1 つだけ読む。元の表は `reverse.companies` で、[scripts/company-source.ts](scripts/company-source.ts) が旧商号・旧所在地・インボイスの列を JSON の文字列にして SDB に渡し、[src/reverse.ts](src/reverse.ts) が応答の形に戻す。正引きと同じバージョンを使うので、ジョブも同じ索引から候補の 1 位の法人を引く。

データセットの main が進んだら、Worker をビルドし直してデプロイする（下のデプロイ）。

### stg の索引（R2）

stg の Worker は、静的アセットの代わりに R2 のバケット `company-resolver-index-stg` の索引を読む（バインディング `INDEX`）。`INDEX` があれば R2 を、無ければ `ASSETS` を読む（[src/assets.ts](src/assets.ts)）。R2 用の生成コードは [src/sdb.r2.generated.ts](src/sdb.r2.generated.ts)。

`pnpm index:stg` が索引を作り、R2 に置いて検査し、使用中のバージョンを切り替える。`CLOUDFLARE_ACCOUNT_ID`・`R2_ACCESS_KEY_ID`・`R2_SECRET_ACCESS_KEY` を環境変数に設定する。`SDB_PUBLISHED_TOKEN` と `SDB_INITIAL_BUILD` は使わない。Worker は使用中のバージョンを 1 分ごとに確かめるので、データの更新では Worker をデプロイし直さない。検索の設定や列を変えたときと、SDB を上げて索引の形式が変わったときは、`pnpm index:stg --update` を実行する。`--update` がないと、今の Worker が新しい索引を読めないので、R2 に置く前に止まる。その後に、書き換わった `src/sdb.r2.generated.ts` をコミットして Worker をデプロイする。先に Worker をデプロイすると、読める索引が R2 に無いので検索が失敗する。

毎週月曜 5:00 JST に [.github/workflows/index-stg.yml](../.github/workflows/index-stg.yml) が実行する。決まった 1 社を会社名と法人番号の両方から引けることを確かめたあと、`bench` の 117 件を、使用中の索引と新しい索引の両方で検索して比較する。データが更新されると応答も変わるので、変わった問い合わせが 1 割までなら切り替える。次のどれかに当てはまるときは切り替えず、ジョブが失敗する。

- 応答が変わった問い合わせが 1 割を超えた
- 入力のデータのバージョンが同じなのに応答が変わった
- 読取回数かバイト数の合計が 5% を超えて増えた
- 応答が同じ問い合わせで、読み込みの段数が増えた
- 決まった 1 社を引けなかった、または検索がエラーになった

最後の場合を除いて、新しい索引を R2 に置いてあるので、手元で `SDB_HOST=r2 pnpm exec sdb versions compare <ID>` を実行すると、変わった応答を前後で見比べられる。問題がなければ `SDB_HOST=r2 pnpm exec sdb versions deploy <ID>` で切り替える。検索の設定や列を変えた直後は、使用中の索引を同じ設定で読めないので比較しない。

成功したら、新しい 3 つと使用中のものを残して、古いバージョンを R2 から消す。数えるのは、検索の設定と列が同じバージョンの中だけで、設定を変える前のものは残る。Actions の画面から手動でも実行できる。

手元で古いバージョンを消すときは `SDB_HOST=r2 pnpm exec sdb versions prune --keep 3` を実行する。前のバージョンに戻すときは `SDB_HOST=r2 pnpm exec sdb versions list` で ID を確かめ、`SDB_HOST=r2 pnpm exec sdb versions deploy <ID>` を実行する。

### 証券コード（data.queria.io）

Worker は DuckLake のカタログを読まず、FDL の公開目録と、必要に応じて同じコミットの Iceberg から `reverse.securities` の Parquet を引き、Hyparquet で直接読む（`src/source.ts`・`src/securities.ts`・`src/lookup.ts`）。読み先は `cloudflare.config.ts` の `DATA_URL` と `DATA_SOURCE`（`datasets/queria/company_resolver/`）。data-gateway へのサービスバインディング（`GATEWAY`、entrypoint は `Internal`）で読む。この入口は同じ Cloudflare アカウントの Worker 用で、トークンなしで公開データを読める。フッターは拠点のキャッシュ（Cache API）に置くので、同じ拠点で 2 回目に読むときは行グループの 1 回だけになる。workers.dev では Cache API が効かないので、毎回フッターも読む。

## コマンド

```bash
pnpm build:data  # 正引きと逆引きの索引を public/data/ に置く (データセットの main から)
pnpm test        # vitest (Workers ランタイム)。索引は test/fixture/ (リポジトリの直下で uv run python worker/test/make-fixture.py)。正引きと逆引きは test/fixture/assets/ を静的アセットとして読む
pnpm typecheck
pnpm check       # oxlint + oxfmt --check
pnpm tsx bench/run.ts <queries.jsonl>   # 手元の public/data/ で正解率と読んだファイル・処理時間を計測
pnpm tsx bench/ledger.ts <ledger.jsonl> <更新前の public/> <更新後の public/>   # 台帳の更新の前と後の索引で、照合の答えの変化を計測
pnpm tsx bench/ablate.ts <queries.jsonl>...   # 照合の規則を 1 つずつ外して、精度の変わり方を計測 (規則は ../DESIGN.md)
node bench/latency.mjs https://company-resolver.queria.io   # 手元から API の応答時間を計測
```

## CSV の取得期限と削除

`GET /v1/jobs/{id}` と結果の取得は最初の `created_at` から 7 日間。`expires_at` ちょうどから 404 を返し、新たなキュー処理も始めない。期限前に開始した転送や処理、取得済みのコピーは取り消せない。再送して別のジョブを作ると別の期限になる。

R2 の `JOBS` には次のデータを保存する。すべて `jobs/{id}/` 以下で、キューには処理の種類、ID、世代、分割位置を送る。CSV の列や値は送らない。

| 対象 | 保存内容 |
| --- | --- |
| `job.json`、`input/{segment}.json` | 見出しや進捗管理情報、照合に使わない列も含む入力行 |
| `input/{segment}/{chunk}.json`、`expanded/` | 分割した入力と展開済みの印 |
| `output/`、`result/` | 分割結果と連結結果。処理に失敗した行も入力とエラー状態を含む |
| `runs/{generation}/` | 自動再実行の分割入力、印、結果。元の入力は共用し、過去の世代も削除規則の対象 |

受付に失敗すると、その要求で書き込もうとした入力と管理情報をまとめて削除する。削除失敗や中断、一部のキュー送信後に別の処理が書いた断片にもバケットの削除規則が必要になる。

[削除規則](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)は各オブジェクトの書き込みから 7 日で削除対象にする。再実行や管理情報の上書き、遅れて作った結果は起算点が遅くなる。削除は通常、対象時刻から 24 時間以内で、さらにかかる場合もある。取得期限での物理削除は保証できない。[バケットロック](https://developers.cloudflare.com/r2/buckets/bucket-locks/)は削除規則に優先する。

受付、進捗、結果の応答には失敗時も `Cache-Control: no-store` を指定する。API の共通エラー処理では、例外の本文や保存先のパスをログに残さず、API の種類とデータ読み込みエラーかどうかだけを記録する。基盤のアクセスログや外部の監視に記録される URL とヘッダーは別途確認する。ジョブ ID やキーを問い合わせに添付しない。

### 削除設定の確認

`worker/` で、対象環境の読み取り権限がある場合に限り実行する。下記は stg の例。本番は `queria-company-resolver-jobs`、自分の環境は `company-resolver-jobs` をそれぞれ確認する。設定だけを読み、オブジェクトやジョブ ID は取得しない。

```bash
set -eo pipefail
bucket=queria-company-resolver-jobs-stg
{
  pnpm exec cf r2 buckets lifecycle get "$bucket" &&
  pnpm exec cf r2 buckets locks get "$bucket"
} | jq -s . | node --import tsx scripts/check-job-lifecycle.ts
```

手元の模擬設定でも確認できる。標準入力は削除規則とロック設定の順で 2 件を並べた JSON 配列。

```bash
echo '[{"rules":[{"enabled":true,"conditions":{"prefix":"jobs/"},"deleteObjectsTransition":{"condition":{"type":"Age","maxAge":604800}}}]},{"rules":[]}]' | node --import tsx scripts/check-job-lifecycle.ts
```

`jobs/` に有効な 7 日の削除規則が 1 件あり、重複する削除規則や有効なロックがない場合に終了コード 0 を返す。取得失敗や形式不明なら未確認として扱い、利用開始前に設定を見直す。環境、確認日時、判定を記録する。設定だけでは物理削除の完了は分からない。実際の削除を確認する場合は、検証環境で架空の入力だけを使い、期限後の 404 と、最後の書き込みから 7 日と 24 時間を経た後の対象ジョブ配下の残存件数を別々に確かめる。残存時は書き込み時刻、規則の変更時刻、ロックを再確認する。

## デプロイ

Cloudflare の Workers Builds が、`production` ブランチへの push を `pnpm run deploy`（`cf deploy`）で本番（`queria-company-resolver`）に、`main` への push を `pnpm run deploy:stg`（`cf deploy --mode stg`）で stg（`queria-company-resolver-stg`、https://company-resolver.stg.queria.io）にデプロイする。どちらもルートは `worker/` で、ビルドのコマンドは空にしてある。本番の索引を作る `pnpm build` は deploy のスクリプトの中で走る。stg の索引は `pnpm index:stg` で別に更新する。プレビューのデプロイはしない。main に入った変更は、main → production の PR を「Create a merge commit」でマージすると本番に出る。

stg は誰でも呼べるが、stg の Queria で発行した API キーが要る。キーは stg の Queria で照合する。索引は本番と同じ data.queria.io のデータセットから作る。`/v1/jobs` のバケットとキューは stg 専用（`queria-company-resolver-jobs-stg`・`company-resolver-jobs-stg`・`company-resolver-jobs-dlq-stg`）。

データセットの main が進んだとき（毎日の Sync）は、`.github/workflows/sync.yml` の `deploy` ジョブが本番のトリガーの deploy hook（シークレット `WORKERS_DEPLOY_HOOK_URL`）を呼び、production をビルドし直して本番にデプロイする。

`/v1/jobs` が使う R2 のバケットとキューは、最初のデプロイの前に作る。利用開始前に環境ごとに下記の削除規則を設定し、確認する。

新規バケットには次の削除規則を追加する。既存の規則（マルチパートの中断など）は保持する。`cf r2 buckets lifecycle replace` は全規則を置換するので、下記の 1 件だけで置換しない。

```json
{
  "id": "expire-jobs",
  "enabled": true,
  "conditions": { "prefix": "jobs/" },
  "deleteObjectsTransition": { "condition": { "type": "Age", "maxAge": 604800 } }
}
```

```bash
pnpm exec cf r2 buckets create --name queria-company-resolver-jobs
pnpm exec cf queues create --queue-name company-resolver-jobs
pnpm exec cf queues create --queue-name company-resolver-jobs-dlq

# stg
pnpm exec cf r2 buckets create --name queria-company-resolver-jobs-stg
pnpm exec cf r2 buckets create --name company-resolver-index-stg
pnpm exec cf queues create --queue-name company-resolver-jobs-stg
pnpm exec cf queues create --queue-name company-resolver-jobs-dlq-stg
```

stg の Worker は、`pnpm index:stg` で索引を置いてからデプロイする。

## FDL のミラーを更新するとき

ミラーには `fdl mirror` が使える FDL CLI を PATH に入れてください。旧ミラーがある場合は別の場所に退避し、初回は空のフォルダに取得します。`.fdl-mirror/` はローカル専用で、R2 に同期しません。

正引き・逆引きの索引は SDB の `source/fdl` が FDL SDK 0.37.0 でコミットを確定し、DuckDB で同じコミットの Iceberg カタログを読みます。

旧目録のファイル一覧と、同じコミットの Iceberg から一覧を取得する新形式に対応しています。新形式のミラーには Parquet に加えて表の REST 応答、Avro、削除行がある場合は Puffin が必要です。初回の取得後は付属のスクリプトで差分を取得できます。ミラーが取得するのは実行時点の最新版です。単一の保存先で同時に複数の更新を実行しないでください。

## 運営法人の履歴を用意する

事業所照合を使うときは通常の索引構築後に、[事業所の履歴](../README.md#事業所番号から運営法人の候補を調べる)の全件 Parquet を用意します。Python と DuckDB が必要です。

```sh
python scripts/build-operators.py public/operators long_term_care.parquet disability_welfare.parquet
```

公表日の一覧と4,096個のファイルを ASSETS から読みます。サービスごとに公表日の全件が必要です。抜粋では欠測と未収録を区別できません。生成物には原票の名称と住所が含まれます。公開前に配信経路と出典表示、容量を確認し、不要な旧版を含めないでください。通常のビルドにこの手順は含みません。台帳を読めない環境では事業所照合の受付は 503 を返します。

### 大阪府の台帳を加える場合

[大阪府 介護サービス事業所一覧](https://data.bodik.jp/dataset/270008_care_service)の2026年3月1日時点の[CSV](https://data.bodik.jp/dataset/b044e63c-61c1-4c59-b004-9cc2feadf262/resource/bbc66f5d-b540-4ecc-8557-75fe935e96b0/download/270008_care_service.csv)を osaka.csv として用意します。市町村の行や別の時点のファイルに置き換えると検査に失敗します。CSV と照合用の中間ファイルは公開ディレクトリの外に置きます。

```sh
queria sql -f scripts/osaka-names.sql --format csv --out nta.csv --timeout 600
python scripts/osaka.py osaka.csv nta.csv > osaka.jsonl
python scripts/build-operators.py public/operators long_term_care.parquet disability_welfare.parquet --osaka osaka.jsonl
```

原票の法人番号欄が空のため、[国税庁法人番号公表サイト](https://www.houjin-bangou.nta.go.jp/)を加工した変更履歴から、基準日までの商号を抽出します。NFKC と空白除去後の商号が抽出範囲で1法人に限られる場合だけ番号を付けます。過去の履歴には収録漏れがあり得ます。大阪府の原票に法人番号が記載されていたという意味ではありません。

大阪府の原票は [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)、国税庁は[利用規約](https://www.houjin-bangou.nta.go.jp/riyokiyaku/)に従います。加工した結果を共有するときは応答の出典・加工表示・ライセンスのリンクを添えてください。大阪府のファイルが更新された場合は基準日、公開日、サービスの対応、ハッシュと照合期間を確認してから更新してください。

### 複数地域と同名法人を照合する

大阪府だけを扱う場合の手順に代えて、次の手順で複数地域を一度に処理できます。curl が必要です。原票の SHA-256 が変わったときは処理を止め、対象日、列、利用条件とサービスの対応を確認します。原票と中間ファイルは public の外に保管します。

```sh
python scripts/care_lists.py ./lists --download
queria sql -f scripts/local-names.sql --format csv --out registry.csv --timeout 600
python scripts/local_operators.py registry.csv lists/metadata.json > municipal.jsonl
python scripts/build-operators.py public/operators long_term_care.parquet disability_welfare.parquet --municipal municipal.jsonl
```

| 取得元 | 対象と扱い |
| --- | --- |
| [大阪府](https://data.bodik.jp/dataset/270008_care_service) | 2026年3月1日基準、3月30日更新 |
| [岐阜県](https://gifu-opendata.pref.gifu.lg.jp/dataset/c11178-005) | 2026年3月更新の22市町に限定。基準日は月単位のため月末を格納し、precision は month。3月31日から参照 |
| [堺市](https://data.bodik.jp/dataset/271403_sakai_kyotakuservice) | 2026年12月1日基準、12月8日更新。居宅、地域密着型、施設の3表 |

このデータベースは以下の著作物を改変して利用しています。【全県データ】介護サービス事業所一覧（岐阜県）、介護サービス事業所一覧（大阪府）、居宅サービス等事業所一覧表・地域密着型施設等一覧表・施設一覧表（堺市）。いずれも[クリエイティブ・コモンズ・ライセンス 表示 4.0 国際](https://creativecommons.org/licenses/by/4.0/deed.ja)。[岐阜県の規約](https://www.pref.gifu.lg.jp/uploaded/attachment/467216.pdf)も確認してください。サービス別に整理し、国税庁の法人番号変更履歴と照合しています。市区町村の判定に使った事業所住所は補助資料の照合結果に含めません。

各資料の基準日までに変更と更新の両方が記録された商号を使います。同じ商号が複数あれば、本店の都道府県・市区町村が事業所の住所の先頭と一致する法人を調べます。所在地の欠落や同じ市区町村内の重複があれば選びません。一致しても本店と事業所が異なる場合は誤ることがあります。確認済みの関係として転用しないでください。

### 公示の適用

[公示の取得と通知](https://github.com/queria-io/company-resolver/pull/138)で作った JSONL をビルド時に `--notices osaka-notices.jsonl` で追加できます。ローカル処理では締切日、自治体の JSONL、公示の JSONL の順に指定します。自治体の資料がなければ `-` を指定します。公開用の入力に検証専用の資料を混ぜないでください。公示の対象外や未掲載を営業中とは判定できません。

自治体台帳の継続取得と全国の収録状況は[日次確認の手順](scripts/CARE.md)を参照。

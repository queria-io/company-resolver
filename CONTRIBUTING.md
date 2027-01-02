# 開発への参加

不具合の報告と改善の提案は [Issues](https://github.com/queria-io/company-resolver/issues) で受け付けています。PR も歓迎します。

## API（`worker/`）

Node.js と pnpm を使います。

```bash
cd worker
pnpm install
pnpm test        # テスト。手元の小さな索引（test/fixture/）を読み、外部のサービスに接続しない
pnpm typecheck
pnpm check       # oxlint と oxfmt
```

本物の索引で API を手元で動かすときは、正引きの索引を作ってから `pnpm dev` を実行します。`http://localhost:8787` で API が動きます。

```bash
pnpm build:data   # worker/README.md の公開版取得用の認証を設定し、正引きと逆引きの索引を public/data/ に置く（data.queria.io から約 1.8 GB、数十分かかる）
pnpm dev
curl -G http://localhost:8787/v1/forward --data-urlencode "name=トヨタ自動車株式会社"
```

手元の設定は `worker/cloudflare.config.ts` の `development` です。数 GB の写しを作らずに済むよう、証券コードの表は `https://data.queria.io/datasets/queria/company_resolver/` から HTTP の Range で読みます。試した証券コードに要る範囲だけを読むので、data.queria.io の上限（IP アドレスごとに 1 分 300 回のファイルの読み）にはふつう当たりません。大きな CSV の照合（`/v1/jobs`）の R2 とキュー（dead letter のキューを含む）、IP ごとの回数の上限は、`cf dev` が手元に作ります。

## データセット（直下）

索引は dbt で作ります（`models/`）。`worker/test/fixture/` の小さな索引は、リポジトリの直下で `uv run python worker/test/make-fixture.py` を実行して作り直します（[dataset-shared](https://github.com/queria-io/dataset-shared) を `shared` に clone するか、手元の clone へのシンボリックリンクを `shared` に置きます。どちらも `.gitignore` で無視され、コミットに入りません）。

次のものは、片方だけ変えないでください。

- 商号の正規化: `macros/normalize.sql` と `worker/src/normalize.ts`
- 正引きの表のファイルの分け方（`dbt_project.yml` の `vars` と `worker/scripts/build-data.mjs`）と `worker/src/forward.ts` の読み方
- `reverse.companies` の列と `worker/scripts/company-source.ts`・`worker/src/reverse.ts` の読み方
- `reverse.securities` の列・並び・行グループと `worker/src/securities.ts` の読み方

公的データだけを使います。個人の情報（代表者名、個人事業主の電話番号など）は持ちません。

## PR

- コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) で書きます
- [DESIGN.md](DESIGN.md) の観点（精度・処理速度とメモリ使用量・データモデル・説明可能性）への影響を PR に書きます

## 変更前の商号と市区町村を確認する索引

`forward.exact_names` に `historical_conflict` が必要です。変更前の索引と新しい読み取りコードを組み合わせると、論理スキーマの検査で失敗します。逆の組み合わせも避けます。

- データの作成時は `historical_names` と `exact_names` を同じ法人番号のバージョンから作ります。過去の商号と過去の住所を別々に集めて組み合わせると、実在しなかった組が生じます。
- `uv run python worker/test/test_history.py` で同一法人、別法人、法人格、市区町村、訂正を検査します。小さな索引を再生成した後に Worker のテストを実行します。
- 切り替え時は新しいデータのバージョンから索引を作り直し、読み取りコードと同じ組で検査します。外部の索引を使う場合は既存の参照先を上書きせず、別の保存先で確認してから参照先とコードを一緒に切り替えます。復旧時も直前のコードと索引の組に戻します。

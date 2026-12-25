# CLAUDE.md

Queria Company Resolver（法人名寄せ API）。企業名・住所・電話番号・URL から法人番号を照合する。照合の規則と応答の形は [DESIGN.md](DESIGN.md) が正。

- 直下: 正引きと逆引きの入力表を作る dbt のデータセット（Queria の `company_resolver`）。法人番号のデータセットを読み、毎日 `.github/workflows/sync.yml` が作り直す（`scripts/build.sh` で dbt を流して fdl commit）。Sync で main が進むと、Workers Builds の deploy hook で Worker をビルドし直し、SDB が正引きと逆引きの索引を生成して静的アセットに置く（`sdb build`）
- `worker/`: Cloudflare Workers の API。正引きと逆引きは静的アセットのファイルを丸ごと読む。stg は R2 に置いた索引を Range で読む。証券コード検索だけは、DuckLake のカタログを読まず、FDL の main が指すバージョンの Parquet を直接読む
- 正引きと逆引きの表のファイルの分け方（`worker/sdb.config.ts` で宣言し、Worker は生成された `worker/src/sdb.generated.ts` を読む。stg は `pnpm index:stg` が生成する `worker/src/sdb.r2.generated.ts` も使うので、両方を作り直す）と `worker/src/forward.ts`・`worker/src/reverse.ts` の読み方、`reverse.securities` の列・並び・行グループと `worker/src/securities.ts` の読み方は、片方だけ変えない。商号の正規化は `macros/normalize.sql` と `worker/src/normalize.ts` を同じ規則に保つ
- テーブルは毎回まるごと作り直す（incremental にすると削除ファイルができ、証券コード検索の Worker が問い合わせのたびに削除ファイルも読む）
- 改修では DESIGN.md の観点（精度・処理速度とメモリ使用量・データモデル・説明可能性）で影響を確認し、PR に記載する
- 公的データだけを使う。個人の情報（代表者名、個人事業主の電話番号など）は持たない
- PR 本文には変更内容と検証方法を書く
- 文書は技術文書として一般的な用語で書く（照合・比較方法・評価指標・正規化 など）
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

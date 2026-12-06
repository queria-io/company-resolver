# Queria Company Resolver

企業名・住所・電話番号・URL から、国税庁の法人番号を照合する API です。日本語名は「法人名寄せ API」です。法人番号とあわせて、本店所在地の地域コード（市区町村コード・町字 ID・国勢調査の小地域コード）を返します。

このリポジトリは、Queria が運用する API（company-resolver.queria.io）のソースです。自分の Cloudflare アカウントで同じ API を動かすこともできます（[セルフホスト](#セルフホスト)）。

開発中です。照合の規則と応答の形は [DESIGN.md](DESIGN.md) にあります。

## 何を返すか

- 法人番号・現在の商号・本店所在地
- 本店所在地の地域コード。[Queria Geocoder](https://github.com/queria-io/geocoder) で変換する
- 候補ごとの根拠。入力のどの項目が、どの値と、どのように一致したか（完全一致・正規化後の一致・旧商号との一致・編集距離・不一致）
- 法人の状態（存続・登記記録の閉鎖）と、その日付
- 適格請求書発行事業者の登録番号と状態（登録中・失効・取消）と、その日付

完全に一致しない入力（誤字・略称・表記ゆれ）でも、近い候補を根拠つきで返す。1 件に絞れたときだけ `status` を `matched` にする。
通常の候補は、商号の一致や近さ、旧商号との一致、市区町村、法人格を合わせて並べる。

商号の途中までの入力（「トヨタ自」「とよた」）から、前方一致する法人の候補を返す API もある。入力フォームで企業名を補完し、選んだ法人の法人番号と所在地を入れる用途に使える。

10 万行までの CSV は、ジョブとして非同期に照合し、入力の列に法人番号と照合の結果を追加した CSV を返す。

## 使うデータ

公開・再配布・商用利用が可能な公的データだけを使う。

- 国税庁 法人番号公表サイトの全件データと差分データ（商号・所在地・フリガナ・変更履歴）
- 国税庁 適格請求書発行事業者公表サイトの全件データ（法人の登録番号・登録年月日・失効年月日・取消年月日）
- 金融庁 EDINET の有価証券報告書（本店の電話番号）
- 金融庁 EDINET コードリスト（提出者の法人番号と資本金。候補の検索の並べ方に使う）
- 経済産業省 gBizINFO（企業の URL）
- 総務省 市外局番の一覧（電話番号から地域を絞り込む）

## セルフホスト

自分の Cloudflare アカウントの Worker として、同じ API を動かせます。Node.js と pnpm を使います。

```bash
cd worker
pnpm install
npx wrangler login
npx wrangler r2 bucket create company-resolver-jobs
npx wrangler queues create company-resolver-jobs
npx wrangler queues create company-resolver-jobs-dlq
pnpm build:data   # 正引きの索引を public/data/ に置く（data.queria.io から約 1.3 GB、数十分かかる）
pnpm self-host
```

`https://company-resolver.<アカウントのサブドメイン>.workers.dev` で API が動きます。設定は [`worker/wrangler.self-host.jsonc`](worker/wrangler.self-host.jsonc) にあります。R2 のバケットとキューは、大きな CSV の照合（`/v1/jobs`）が使います。

- 逆引きの索引は Queria が公開しているデータセット（`https://data.queria.io/datasets/queria/company_resolver/`）から HTTP の Range で読みます。Queria の毎日の更新にそのまま追従します
- 正引きの索引は、デプロイしたときの `pnpm build:data` の内容に固定されます。新しい法人を引くときは、`pnpm build:data` と `pnpm self-host` をもう一度実行します
- data.queria.io の上限は IP アドレスごとに 1 分 300 回のデータファイルの読みです。足りないときは、Queria の API トークン（`qk_`）を secret の `QUERIA_TOKEN` に入れます（`npx wrangler secret put QUERIA_TOKEN -c wrangler.self-host.jsonc`）。上限がトークンごとに 1 分 3,000 回になります
- API キーの照合は行いません。回数の上限は一括照合（`/v1/forward/batch`）と CSV の照合（`/v1/jobs`）の IP ごとの上限だけです。外に公開するときは、Cloudflare の WAF のレート制限などで上限をかけます

## 開発

テストの実行、手元で API を動かす方法、開発への参加の手順は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## ライセンス

[MIT](LICENSE)

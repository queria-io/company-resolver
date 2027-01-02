# 住所と法人を順番に一括照合する

Python 3.11 以上の標準ライブラリで動きます。次の 2 行のような UTF-8 の JSON Lines を用意します。ブラウザ用ではなく[サーバー用の開発者キー](https://queria.io/settings/developer-keys)を環境変数 `QUERIA_DEVELOPER_KEY` に設定してください。キーをファイルやコマンド履歴に残さないでください。

```jsonl
{"name":"株式会社サンプル","address":"東京都中央区日本橋一丁目","address_kind":"headquarters"}
{"name":"株式会社サンプル","address":"東京都中央区新富一丁目","address_kind":"site"}
```

このディレクトリで実行します。住所だけの場合は address、法人だけの場合は name が必須です。空の任意項目は省略します。行ごとに 200 文字以内の項目を使います。住所照合では address だけ、法人照合では name、address、address_kind だけを API に送ります。外部送信できるデータを使い、入力・出力・SQLite はアクセスを限定した場所に置いてください。

```sh
umask 077
python3 resume.py company input.jsonl companies.sqlite > companies.jsonl
python3 resume.py address input.jsonl addresses.sqlite > addresses.jsonl
python3 -m unittest
```

どちらも POST /v1/forward/batch を繰り返します。1,000 行なら法人は 20 件ずつ 50 回、住所は 25 件ずつ 40 回です。呼び出し間隔は 6.2 秒です。同じ IP の別プロセスなどで 429 が返った場合は時間を置いてください。法人の非同期 CSV（POST /v1/jobs）とは別の処理です。

## 失敗からの再開

- 同じコマンドを再実行すると、保存済みの行を飛ばし、最後に全行を入力順で出力します。同じ内容の行も 1 行ずつ数えます。複数プロセスで同じ SQLite を共有しないでください。
- 通信失敗や応答件数の不一致ではそのまとまりを保存せず停止します。行単位の不正な応答はその行だけ未保存にし、出力に error を入れて終了コード 1 を返します。候補なしは正常な照合結果です。出力ファイルは実行開始時に空になるため、成功を確認してから取り込みます。
- 入力や順序を変更した場合、または source.version が変わった場合は別の SQLite で最初から実行します。版が不明なら停止します。過去版を指定してサーバーに再計算させる機能はありません。照合規則も追跡したいときは実行日とコードの版を別途記録してください。

## 移行時の項目対応

| 利用したい値 | 応答の項目 | 注意点 |
| --- | --- | --- |
| 法人番号 | results[0].legal_entity_number | 行の status が matched の場合だけ確定値として扱う。既存番号と異なる場合は再確認 |
| 法人の状態と履歴 | results[].status、close_date、successor_legal_entity_number | active と closed は候補の状態。承継先は別番号。履歴全体は法人番号の原典で別途確認 |
| 本店所在地 | results[].prefecture、city、local_government_code | 事業所の所在地とは区別する。入力が事業所なら address_kind に site を指定 |
| 同名の数 | same_name_count | 閉鎖法人を含む総件数や全国の該当件数とは異なる |
| 住所 | address、results[].full_address、results[].unmatched_address | 入力、照合できた範囲、残りの文字列を分ける。残りを一律に建物名と解釈しない |
| 出典・版 | source.attribution、source.version | 各行に保存。公開時には出典を表示 |

たとえば次のコマンドは市区町村コードで存続法人の候補を絞り、入力行の判定別に集計します。候補数には API の返却上限があり、法人台帳全体の集計には使えません。

```sh
jq -r 'select(any(.results[]?; .local_government_code == "131024" and .status == "active")) | .status' companies.jsonl | sort | uniq -c
```

[法人の OpenAPI](https://company-resolver.queria.io/openapi.json) と [住所の OpenAPI](https://geocoder.queria.io/openapi.json) も参照してください。

# 取引先の法人情報の変更を確認する

Python 3.11 以上と uv を使います。監視する法人番号を 1 行に 1 件、半角 13 桁で書きます。次の例では国税庁を指定します。状態と通知先は利用者が管理します。

```sh
mkdir -m 700 "$HOME/company-watch"
cd "$HOME/company-watch"
printf '%s\n' 7000012050002 > numbers.txt
# watch.py をこのディレクトリにコピーしてから実行
uv run watch.py --db state.sqlite sync numbers.txt
uv run watch.py --db state.sqlite events
```

- 初回は最新の公開バージョンを記録します。初回から過去分を比較する場合は、`uvx queria@0.76.3 dataset versions queria/houjin_bangou` にある開始バージョンの ID を `sync numbers.txt --from-version ID` で指定します。
- 初回以降はファイルを指定せずに `sync` を毎日実行できます。前回以降の公開バージョンを古い順に読み、追加したイベント数を出力します。追加した法人は最新のバージョンから監視します。外した法人の過去の記録と未送信の通知は残ります。
- `events` は送信済みも含めて 1 行に 1 件の JSON を出力します。`events --id ID` で 1 件を取り出せます。記録に取引先や旧所在地が含まれるため、ログへの転記を避け、保存期間と公開撤回時の削除手順を決めてください。
- 読み取りに失敗したら、同じ DB で再実行します。比較結果と処理位置をバージョンごとにまとめて保存します。前回のバージョンが一覧から消えた場合は停止します。欠落期間を別途確認してから新しい DB で監視を再開してください。

## 監視対象の管理と失敗の確認

```sh
uv run watch.py --db state.sqlite list
uv run watch.py --db state.sqlite add additions.txt
uv run watch.py --db state.sqlite remove removals.txt
uv run watch.py --db state.sqlite sync
uv run watch.py --db state.sqlite failures
uv run watch.py --db state.sqlite events --id ID
```

- `list` は監視中の法人番号を出力します。`add` と `remove` は初回と同じ形式のファイルで追加・解除します。重複した番号は 1 件と数えます。`add` は監視中の法人を最新のバージョンまで同期してから追加します。途中で止まった場合は同じ引数で再実行してください。
- `remove` は手元の DB を直ちに更新します。最後の番号を解除すると処理位置を消し、次の追加時に最新のバージョンから始めます。同期にファイルを付ける `sync numbers.txt` は対象全体を置き換えるため、古いファイルを定期実行に残すと解除した法人が再登録されます。
- `failures` は未送信のうち送信に失敗した通知だけを ID と試行回数で表示します。後続の未試行分は含みません。ID から `events --id` で本文を取り出せます。送信先を復旧後に `deliver` で再開してください。

## 通知内容

`before` と `after` は各バージョンの公表値です。`type` は新たに掲載されたときが `appeared`、値が変わったときが `changed`、台帳から消えたときが `missing` です。閉鎖は `is_closed`、承継先は `successor_legal_entity_number` で確認します。未掲載だけでは閉鎖や撤回の理由は分かりません。

`fields` は差が出た列です。各バージョンの変更年月日は `change_date`、処理区分は `process`、訂正区分は `correct`、変更事由の詳細は `change_cause` です。`detected_at` は手元で検知した日時（UTC）です。`previous_version` と `version` で比較したバージョンを特定できます。
同じ法人・同じ公開バージョンの差を 1 通にまとめます。両方のバージョンに掲載された法人は、変更履歴の追加行を `history.added`、消えた行を `history.removed` に収録します。履歴の連番や並びの変化は無視し、同じ内容の行は件数で比較します。履歴だけが変わったときは `changed` で `fields` は空です。履歴の追補や訂正を含むため、追加行がすべて新たに起きた変更とは限りません。承継先は元の法人とは別に確認し、必要なら `add` で追加してください。自動で監視先を置き換えることはありません。

履歴の差がない場合、新規掲載・未掲載の場合、旧形式の DB から最初にバージョンを進めた場合は `history` が null です。履歴に残らない中間の変更や比較対象外の列の修正は検出できません。履歴表も読めるバージョンが必要です。監視対象の過去の履歴も手元に保存するため、対象の履歴件数に応じて読み取り量・メモリ・保存容量が増えます。

## 署名付きで送る

通知が必要な場合のみ、環境変数 `WATCH_URL` に自分が管理する HTTPS の受信先、`WATCH_SECRET` に受信先と共有する十分に長いランダムな秘密値を設定して、次を定期実行します。送信先ごとに DB を分け、同じ DB の操作は順番に実行してください。

```sh
uv run watch.py --db state.sqlite deliver
```

受信側では次の順に処理します。

1. `X-Timestamp`（Unix 秒）と現在時刻の差を確認します。例えば 5 分を超えたら拒否します。
2. ヘッダーの時刻の文字列、ピリオド、受信したままの本文を連結し、共有秘密値を鍵に HMAC-SHA256 を計算します。`sha256=` に小文字の 16 進表記を続けた値を、`X-Signature` と定時間で比較します。
3. 本文の `id` を一意キーにして、受信記録と業務データの変更を同一トランザクションで確定します。`Idempotency-Key` にも同じ値が入ります。処理済みの ID は再適用せず、成功時と同じく HTTP 2xx を返します。

[receive.py](receive.py) は受信処理の例です。HTTPS の受信先で送信元ごとに専用の SQLite DB を用意し、次のように呼び出します。

```python
from receive import receive

applied = receive(
    db,
    secret,
    headers.get("X-Timestamp"),
    headers.get("X-Signature"),
    headers.get("Idempotency-Key"),
    raw_body,
)
```

初回は `True`、重複時は `False` が返り、どちらも成功です。例外時には成功を返さず、内容や秘密値をログに記録しないでください。順番に受信する前提で、`inbox` に本文、`companies` に通知された法人の最新値（未掲載は JSON の null）を保存します。重複排除には再送される可能性のある期間の ID が必要です。

タイムアウトや 2xx 以外の応答で送信処理は停止します。転送先は追いません。次の `deliver` で未送信の先頭から同じ ID で再送します。受信側で確定後に通信が途切れると同じ通知が再度届きます。

出典は[国税庁法人番号公表サイト](https://www.houjin-bangou.nta.go.jp/)のデータを Queria が加工した `houjin_bangou.legal_entities.legal_entity_numbers` と `houjin_bangou.legal_entities.legal_entity_number_changes` です。法人番号システム Web-API 機能を利用して取得した情報を含みます。内容は国税庁が保証するものではありません。

## 事業所の運営法人番号を確認する

`operators.py` と `watch.py` を同じディレクトリに置きます。手元に[運営法人の履歴](https://github.com/queria-io/dataset-mhlw/pull/67)を Parquet で用意します。介護の `mhlw.long_term_care.establishment_operators` と障害福祉の `mhlw.disability_welfare.establishment_operators` は、それぞれ専用の監視リストと DB で扱ってください。全事業所を含む公表日ごとの履歴を使用します。特定の事業所だけに絞ったファイルでは欠落を判定できません。

```sh
printf '%s\n' 'service_code,establishment_number' '65,0012345678' > sites.csv
uv run operators.py --db sites.sqlite sites.csv operators.parquet
uv run watch.py --db sites.sqlite events
```

- サービスコードは障害福祉が2桁、介護が3桁です。事業所番号は先頭のゼロや途中の英字を含む10文字です。毎回リスト全体を渡します。外した事業所の通知履歴と未送信分は残ります。
- 初回と新規追加時は最新の公表日を記録します。追加時に過去の公表日から順に比較するには `--replay` を付けます。公表データが更新されたら、前回の基準日を含む新しい履歴で同じコマンドを再実行します。出力は追加通知数です。
- 同じサービスコードと事業所番号で、連続する公表日にそれぞれ一意の有効な番号があり、番号が異なるときに `operator_number_changed` を記録します。同じ番号の重複はまとめます。番号は桁数と検査用数字で確認します。
- 未掲載の `missing`、番号が無効または空の `invalid`、有効と無効の混在や複数番号の `conflict`、番号が一意の `reported` の間で状態が変化すると `operator_review` を記録します。前後の `observed_on`、原票の URL と SHA-256 を確認してください。原票の訂正や番号の再利用もあり、実際の運営法人の交代、交代日、廃止を断定できません。
- 最新期にサービス全体がないとき、途中の半期が欠けたとき、前回の基準日が見つからないとき、前回分の状態や番号が修正されたときは更新を止めます。欠けた履歴を復元するか、訂正を確認してから別の DB で再開してください。前回より古い公表日の遡及修正は検出しません。

通知は上記と同じ手順で、送信するときだけ `uv run watch.py --db sites.sqlite deliver` を実行します。通知 ID は表名・サービスコード・事業所番号・変更後の基準日から作ります。受信例は `operator_notifications` に最後に通知された公表値を保存します。遅れて届いた以前の通知は `inbox` だけに残します。

出典は[障害福祉サービス等情報公表システム](https://www.wam.go.jp/content/wamnet/pcpub/top/sfkopendata/)（[利用規約](https://www.wam.go.jp/content/wamnet/pcpub/syogai/shofukupubsys/shofukupubsys02.html)）と[厚生労働省の介護サービス情報公表システム](https://www.mhlw.go.jp/stf/kaigo-kouhyou_opendata.html)（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)）です。Queria が公表データを抽出・加工し、比較した結果です。

## 事業所の指定・廃止・休止・再開を公示で確認する

同じ事業所番号でもサービスによって届出が異なります。監視 CSV は operators.py と同じ service_code,establishment_number の2列です。制度ごとに分けます。公表日と異動日の両方が指定日以前の事実だけを、既存の署名付き通知の送信待ちに登録します。送信は別途 deliver を実行したときだけです。

```sh
python osaka_notices.py ./gazettes > osaka-notices.jsonl
python notices.py --db welfare.sqlite --as-of 2026-06-30 welfare.csv osaka-notices.jsonl
```

Python 3.11 以降、curl、Poppler の pdftotext を使います。取得対象は大阪市公報の[2026年4月30日](https://www.city.osaka.lg.jp/koho/20260430.html)と[5月29日](https://www.city.osaka.lg.jp/koho/20260529.html)の指定障害福祉サービスに関する別紙4件です。[大阪市の利用条件](https://www.city.osaka.lg.jp/main/site_policy/0000000124.html)に従い、指定・廃止をサービス別に分割した結果に出典と加工表示を添えます。原票の URL、ハッシュと行数を固定しています。このコマンドは固定した4件の再検証用です。今後の公報は[大阪市公報の差分取得](OSAKA.md)の手順で自動取得できます。

### 休止・再開の手元での検証

[香川県の2025年度公表分](https://www.pref.kagawa.lg.jp/kenko/fukushi/1002656/1002676/1002767/1002769.html)の8資料から、介護予防を除く事業所番号、サービス、届出の区分と日付、出典のみを使います。[県の運用ポリシー](https://www.pref.kagawa.lg.jp/about/1022192.html)は原票の商用再配布を一律に許可していません。原文、表、代表者情報は保存しません。手元での検証用に限り、配信用データに含めません。

```sh
python kagawa_facts.py > local-only.jsonl
python notices.py --db local.sqlite --as-of 2026-03-31 care.csv local-only.jsonl
```

### 通知の読み方

- site_notice の action は designated（指定）、closed（当該サービスの廃止）、suspended（休止）、resumed（再開）。同じ適用日について区分が一致しないときは conflict で evidence の原典を確認します。法人自体の閉鎖や承継は推定しません。
- 初回は対象期間の公示も登録します。同じサービス、番号、異動日、区分の再取得は重複登録しません。異なる区分の追記は要確認です。訂正や撤回は自動解決しません。配信された記録は inbox に残し、受信順が逆でも site_notices の新しい日付を古い状態で上書きしません。
- [運営法人の候補](../../README.md)の台帳を組み立てるときは JSONL を --notices で指定します。公示を根拠に古い法人を補う処理を止めても、商号の検索結果は残ります。独立した通知例なので監視先の設定と公示の更新は利用者が行います。

公示の取得と検証は資料ごとに分けます。[大阪市の週次監査](OSAKA.md)は既読号の変更候補で停止します。[神戸市の画像公報](KOBE.md)は確認済みの行だけを入力にできます。[休止・再開の検査](INTERRUPTIONS.md)は件数だけを出力し、通知には使いません。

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
- 同じコマンドの `sync` を毎日実行します。前回以降の公開バージョンを古い順に読み、追加したイベント数を出力します。追加した法人は最新のバージョンから監視します。外した法人の過去の記録と未送信の通知は残ります。
- `events` は送信済みも含めて 1 行に 1 件の JSON を出力します。`events --id ID` で 1 件を取り出せます。記録に取引先や旧所在地が含まれるため、ログへの転記を避け、保存期間と公開撤回時の削除手順を決めてください。
- 読み取りに失敗したら、同じ DB で再実行します。比較結果と処理位置をバージョンごとにまとめて保存します。前回のバージョンが一覧から消えた場合は停止します。欠落期間を別途確認してから新しい DB で監視を再開してください。

## 通知内容

`before` と `after` は各バージョンの公表値です。`type` は新たに掲載されたときが `appeared`、値が変わったときが `changed`、台帳から消えたときが `missing` です。閉鎖は `is_closed`、承継先は `successor_legal_entity_number` で確認します。未掲載だけでは閉鎖や撤回の理由は分かりません。

`fields` は差が出た列です。各バージョンの変更年月日は `change_date`、処理区分は `process`、訂正区分は `correct`、変更事由の詳細は `change_cause` です。`detected_at` は手元で検知した日時（UTC）です。`previous_version` と `version` で比較したバージョンを特定できます。同じ法人の 1 回の更新内で完結した中間の変更や、比較対象の列に出ない修正は検出できません。

## 署名付きで送る

通知が必要な場合のみ、環境変数 `WATCH_URL` に自分が管理する HTTPS の受信先、`WATCH_SECRET` に受信先と共有する十分に長いランダムな秘密値を設定して、次を定期実行します。送信先ごとに DB を分け、同じ DB の操作は順番に実行してください。

```sh
uv run watch.py --db state.sqlite deliver
```

受信側では次の順に処理します。

1. `X-Timestamp`（Unix 秒）と現在時刻の差を確認します。例えば 5 分を超えたら拒否します。
2. ヘッダーの時刻の文字列、ピリオド、受信したままの本文を連結し、共有秘密値を鍵に HMAC-SHA256 を計算します。`sha256=` に小文字の 16 進表記を続けた値を、`X-Signature` と定時間で比較します。
3. 本文の `id` を一意キーにして、受信記録と業務データの変更を同一トランザクションで確定します。`Idempotency-Key` にも同じ値が入ります。処理済みの ID は再適用せず、成功時と同じく HTTP 2xx を返します。

タイムアウトや 2xx 以外の応答で送信処理は停止します。転送先は追いません。次の `deliver` で未送信の先頭から同じ ID で再送します。受信側で確定後に通信が途切れると同じ通知が再度届きます。

出典は[国税庁法人番号公表サイト](https://www.houjin-bangou.nta.go.jp/)のデータを Queria が加工した `houjin_bangou.legal_entities.legal_entity_numbers` です。法人番号システム Web-API 機能を利用して取得した情報を含みます。内容は国税庁が保証するものではありません。

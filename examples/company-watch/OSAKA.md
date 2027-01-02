# 大阪市公報の差分取得

[大阪市公報の当年度一覧](https://www.city.osaka.lg.jp/koho/Curr.html)から通常号と号外を調べ、指定障害福祉サービス事業者の指定と廃止の別紙を取り込みます。対象はこの2区分です。指定の取消し、休止、再開、介護保険の公示や障害児向けの別の公示は含みません。

## 日次実行

macOS または Linux で Python 3.11 以降、curl、Poppler の pdftotext を使います。作業ディレクトリは examples/company-watch です。監視対象を welfare.csv に用意し、次の処理を毎日1回実行します。利用中のスケジューラーで実行する場合、標準エラーと終了コードが非ゼロのときだけ担当者に通知します。

```sh
set -eu
umask 077
python3 sync_osaka.py ./gazette
file=$(python3 -c 'import json; print(json.load(open("gazette/summary.json"))["data_file"])')
python3 notices.py --db welfare.sqlite --as-of "$(TZ=Asia/Tokyo date +%F)" welfare.csv "./gazette/$file"
```

初回は一覧にある全号を取得するため数分かかります。2回目以降は一覧と新しく掲載された号・対象別紙を取得します。取得済みの号は再読しないため、同じ URL の差し替えや撤回には追随しません。年度が替わっても過去に取り込んだ事実を保持します。初回実行前に一覧から外れた号は対象外です。

- 標準出力の new_issues は新着号数、new_annexes は新着別紙数、new_rows は新たな異動件数です。サービス、事業所番号、異動日、区分が同じ場合は最初の出典を残します。
- summary.json は自治体コード、累計件数、出典、確認日 checked_on、取り込んだ異動の最新公表日 published_on と、対応する JSONL のファイル名 data_file・SHA-256 を含みます。件数が増えなくても確認日は更新されます。
- 公表日と異動日が異なる場合に備えて notices.py を毎日実行します。同じ事実の再登録はありません。送信は[通知手順](README.md)で別途行います。

## エラー時

取得失敗、日付や別紙の形式の不一致、未対応のサービスなどでは処理が停止し、正常時の summary.json とその JSONL を保持します。ネットワーク障害の復旧後は同じコマンドを実行します。形式が変わったときは公報、該当する別紙、サービス名とコードの対応を確認し、パーサーとテストを修正して再実行します。自動で登録済みの公示を削除する処理はありません。

[大阪市の利用条件](https://www.city.osaka.lg.jp/main/site_policy/0000000124.html)に基づき、各行の attribution に出典 URL と加工した旨を付けます。公報発行日を公表日、別紙の指定年月日または廃止年月日を異動日とし、複数サービスは分けます。事業者名、住所、PDF 本体は保存しません。

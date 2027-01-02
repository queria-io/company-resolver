# 介護台帳と障害福祉の公示を定期確認する

この処理はローカルで名寄せの補足資料を作成する。公開、配信、定期実行の登録は行わない。Worker のリクエストでは動かない。

## 初回と日次

macOS または Linux で Python 3.11 以上、curl、uv、openpyxl、公報には Poppler の pdftotext を使う。Queria CLI が公開表を読めることを確認する。リポジトリのルートで次を実行する。

```sh
uvx queria@0.76.3 --version
uv venv --python 3.12 "$HOME/.venvs/care"
uv pip install --python "$HOME/.venvs/care/bin/python" openpyxl
"$HOME/.venvs/care/bin/python" worker/scripts/care_job.py "$HOME/.local/state/care" --watch examples/company-watch
```

--watch は [公報取得スクリプト](https://github.com/queria-io/company-resolver/pull/138) があるディレクトリを指定する。別のチェックアウトでもよい。省略すると台帳と全国集計だけを更新する。初回は一時的に法人番号履歴の CSV 約408 MiB と、公報の既刊号の読み込みが必要。キャッシュはリポジトリ外の本人だけが読めるディレクトリに置く。

cron の例。PATH に uvx、curl、pdftotext を含める。日次は1回。--quiet で変更・復旧・失敗時だけ出力し、終了コードが非ゼロなら後続の取り込みを止める。二重起動はロックで拒否する。

```cron
20 6 * * * cd "$HOME/company-resolver" && "$HOME/.venvs/care/bin/python" worker/scripts/care_job.py "$HOME/.local/state/care" --watch examples/company-watch --quiet
```

- 台帳は毎日 CKAN の提供者、データセット、ライセンス、配布先、基準日を照合する。変更時と最終検査から7日経過時に原票を取得し SHA-256 を比較する。堺市は[月初の一覧](https://www.city.sakai.lg.jp/kenko/fukushikaigo/koreishafukushi/jigyo/jigyosha/jigyojouho.html)3種が同じ月になるまで待つ。岐阜県は当月の更新自治体のみを採用し、月末を照合日とする。公開日にはリソースの最終更新日、空なら作成日を使う。
- 最新版の台帳を組み合わせて operators.jsonl を作る。候補には台帳の法人番号との一致、法人名の一意性、同名法人の本店所在地による推定の区別がある。ファイルと入力情報が同じなら再照合しない。法人番号履歴だけの訂正や変換処理の変更を反映するときは --force を使う。検証で --registry を使う場合も、差し替え時は --force を付け、照合日までを含む local-names.sql の結果を渡す。
- 公示は大阪市の当年度の新着号にある指定障害福祉サービスの指定・廃止が対象。休止・再開、行政処分による指定取消しは対象外。週次監査で既読号の変更を検知した場合は OSAKA.md に従い手動で確認する。通知キューへの登録は公報取得ディレクトリの OSAKA.md に従う。
- 終了コード0と当日分の summary.json を確認し、build-operators.py の --municipal に operators.jsonl、--notices に notices/ 以下の summary.json が指す data_file を渡す。候補の行数は事業所数、正解数、実際の承継数とは異なる。

## 例外の確認

summary.json の errors で発行元と工程を確認する。runs.jsonl は取得日、原票のハッシュ、件数、失敗と復旧を残す。通信障害は再実行する。利用条件変更、日付の逆行、公開日の変化を伴わない原票の変更、同じ地域範囲での行数・対応行数の3割超の減少は原典を確認する。条件を再確認せずに旧ファイルを削除して通さない。該当発行元の前回正常分を残し、その回の再照合から除く。他の取得は継続する。失敗時は前回のファイルや部分結果が残り得る。公開には使わない。

月に一度、基準日からの日数、未対応サービス、収録が減った地域、出典の規約変更を確認する。旧世代は復旧に必要な分を退避し、最新の自治体別 JSON と notices/summary.json が参照するファイルを消さない。各時点の原票や候補の完全な履歴を提供する用途には使わない。

## 全国の収録状況

coverage.csv のコードは先頭ゼロを含む6桁の文字列で読む。総務省の全国地方公共団体コードを加工し、Queria の自治体コード表 と照合する。行政区171、北方6村を分母から除く。47都道府県と1,741市区町村を別集計し、政令市20と特別区23を後者に含める。コード体系に差があれば更新日と分類を確認する。

- ods_* は Queria の open_data_coverage.coverage.coverages の care_service を週次で再取得した結果。--force-inventory で即時再取得できる。coverage_changes は前回の集計と異なるコード。行が存在しても形式不備や重複を含み得る。
- care_status は発行元単位の処理状態。monitored はその回に利用した台帳、review は要確認、match_failed は照合失敗、not_monitored は対象外。県の台帳を市町村へ展開して数えない。normalized_rows は地域選択後、eligible_rows は対応サービス等を満たす行、candidate_rows は照合後の延べ行数。
- welfare_notice_status は別制度の公示を独立して記録する。空欄は未確認。未監視は公示がないことを意味しない。

## 出典と利用条件

次の原典を Queria が加工する。第三者の権利、別条件、個人情報は別途確認し、原票や作業ファイルをコミットしない。

- [大阪府](https://data.bodik.jp/dataset/270008_care_service)、[堺市](https://data.bodik.jp/dataset/271403_sakai_kyotakuservice)、[豊中市](https://data.bodik.jp/dataset/272035_care_service)、[南風原町](https://data.bodik.jp/dataset/473502_care_service)、[岐阜県](https://gifu-opendata.pref.gifu.lg.jp/dataset/c11178-005)の介護事業所一覧。[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja) に従い商用利用・加工・再配布時は出典、ライセンス、改変を表示する。[岐阜県の利用条件](https://www.pref.gifu.lg.jp/uploaded/attachment/467216.pdf)も確認する。
- [大阪市公報](https://www.city.osaka.lg.jp/koho/Curr.html)は[大阪市の利用条件](https://www.city.osaka.lg.jp/main/site_policy/0000000124.html)に基づき出典と加工を表示する。対象は公示の事実のみ。
- [総務省の自治体コード](https://www.soumu.go.jp/denshijiti/code.html)は[総務省の利用条件](https://www.soumu.go.jp/menu_kyotsuu/policy/tyosaku.html)、法人番号履歴は[国税庁の利用条件](https://www.houjin-bangou.nta.go.jp/riyokiyaku/)に従い、商用利用・加工・再配布時も出典と加工を記す。全国集計は運用確認用。個別台帳の再利用許諾を示すものではない。

## 基準日の確認待ちと確認済み公報の追加

```sh
python3 worker/scripts/care_job.py "$HOME/.local/state/care" --watch examples/company-watch --pending --kobe-candidates "$HOME/.local/state/care/kobe-candidates.json" --quiet
```

--pending を指定すると、次の8市を初回と30日ごとに検査する。--force-inventory で即時検査する。いずれも [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja) のCSVを Queria が検査・集計した。台帳の更新日は観測日と区別する。

- [箕面市](https://data.bodik.jp/dataset/272205_care_service)、[丹波市](https://data.bodik.jp/dataset/282235_kaigo_service)、[島原市](https://data.bodik.jp/dataset/422037_careservice)、[宇佐市](https://data.bodik.jp/dataset/442119_care_service)
- [四條畷市](https://data.bodik.jp/dataset/272299_8)、[船橋市](https://data.bodik.jp/dataset/122041_r8siteikaigo)、[御坊市](https://data.bodik.jp/dataset/302058_care_service)、[須賀川市](https://data.bodik.jp/dataset/072079_3488_1015940)

date_unverified は基準日が未確認の発行元。pending.json に確認日、原票と説明のハッシュ、件数、検査用数字に不一致があったデータ行番号を残す。pending_changes に挙がった市の掲載元で基準日と対象期間を確認する。検査失敗は pending_errors に記録し、前回の確認日を保持する。未採用の台帳なので有効な5団体の照合には影響しない。更新があっても自動で採用しない。

--kobe-candidates は任意。公報取得ディレクトリの KOBE.md で作成した[神戸市公報第3991号](https://www.city.kobe.lg.jp/documents/10369/3991gazouka.pdf)の候補 JSON を渡す。毎回この号の原本を再取得し、確認済み15行と一致した場合だけ summary.json の kobe.data_file に示すファイルを出力する。reviewed_issue はこの1号の一部を確認したことを表す。新着号の自動監視は含まない。掲載元の移動や差し替えで停止した場合は出典を確認する。原本と未確認の候補を通知に使わない。大阪市とはファイルを分けて notices.py に渡す。[神戸市の利用規約](https://www.city.kobe.lg.jp/documents/19135/20170630041802-1.pdf)に従い、出典と加工を明示する。

# 休止・再開の事実のローカル検証

Python 3.11 以上、curl、Poppler の pdftotext がある環境で、このディレクトリから `python3 -B audit_interruptions.py` を実行します。手元で件数を確認するための検査です。定期実行、配信用データの生成、通知、原票の保存は行いません。

[新潟市の著作権の案内](https://www.city.niigata.lg.jp/homepage/unei/chosakuken.html)と[高松市の案内](https://www.city.takamatsu.kagawa.jp/homepage/thissite.html)では、原資料を無断で商用転載・再配布する許可を確認できません。利用条件を別途確認するまで本番の対象から外します。

## 対象

- [新潟市の事業所情報](https://www.city.niigata.lg.jp/iryo/shofuku/syogaiservice/shisetsuannai.html)の2026年12月1日公表分で放課後等デイサービスの再開1件を確認します。廃止は含めません。[厚生労働省のサービス種類コード](https://www.mhlw.go.jp/content/12200000/001469596.pdf)を使います。
- [高松市の休止等の公表資料](https://www.city.takamatsu.kagawa.jp/kurashi/kurashi/nenkin/kaigohoken/service_jigyosha/kaigo202600401.html)の2026年4〜12月分を調べました。10月分は休止欄の事業所番号2件に対して抽出日付が1件しかなく、対象から外しました。残る8資料の休止19件、再開4件を確認します。名称・所在地の変更、失効、介護予防と総合事業は対象外です。[介護のサービスコード](https://www.kaigokensaku.mhlw.go.jp/zaimu/download/manual_kakunin_2_00.pdf)を使います。

## 検査内容

原票の SHA-256 を照合した後、公表日と異動日を分けて抽出します。高松市は見出しで区分を分離し、事業所番号・サービス・異動日の個数がそろわなければ中断します。原票のテキスト抽出結果から手作業で確認した24件について、事業所番号、サービスコード、区分、異動日、公表日の順に縦線区切りとし、行を昇順に並べ、各行末に LF を付けた SHA-256 を参照値にします。既存の notices.load でも全件が読めることを検査します。

検査対象は実装時に確認した資料です。別の月の精度や網羅率は未検証です。URL から資料が消えた場合やハッシュが変わった場合は、検査を止めて原典を再確認します。

# 神戸市公報の画像から事業所番号と日付の候補を読む

[神戸市公報](https://www.city.kobe.lg.jp/a76598/shise/joho/kouhou/index.html)の指定・廃止の表を確認するための手動処理です。[前々月以前の公報](https://www.city.kobe.lg.jp/a76598/shise/joho/kouhou/pdf_page.html)はリンク先が変わります。[市の利用規約](https://www.city.kobe.lg.jp/documents/19135/20170630041802-1.pdf)で商用利用、複製、公衆送信、加工が認められています。出典と加工を明記し、第三者の権利や個別の利用条件を確認してください。Queria が公報の表を加工しました。

## 実行

macOS の Vision と Swift、Python 3.11 以上、Poppler の pdftoppm を使います。公報の目次から対象ページを選び、表紙を含めて1から数えた PDF のページ番号で指定します。候補ファイルは要確認の状態です。サービス種別と異動区分は目視で確認します。OCR の結果をそのまま配信しないでください。

```sh
set -eu
umask 077
d=$(mktemp -d)
swiftc kobe_vision.swift -o "$d/vision"
for n in 3990 3991; do
  curl -fsS "https://www.city.kobe.lg.jp/documents/10369/${n}gazouka.pdf" -o "$d/${n}gazouka.pdf"
done
curl -fsS https://www.city.kobe.lg.jp/documents/12108/3986gazouka.pdf -o "$d/3986gazouka.pdf"
python3 kobe_ocr.py --vision "$d/vision" --archive "$d/3986gazouka.pdf" 14 15 16 17 18 > "$d/3986.json"
python3 kobe_ocr.py --vision "$d/vision" "$d/3990gazouka.pdf" 24 25 29 30 31 32 > "$d/3990.json"
python3 kobe_ocr.py --vision "$d/vision" "$d/3991gazouka.pdf" 2 3 4 5 6 7 8 > "$d/3991.json"
python3 kobe_reviewed.py "$d/3991gazouka.pdf" "$d/3991.json" > "$d/kobe.jsonl"
```

URL の配布ディレクトリが 12108 の場合だけ --archive を指定します。古いリンクが失効したら掲載ページで現在の URL と内容を再確認してください。原票はファイル名を変えずに保存します。画像は1ページずつ処理し、一時ディレクトリから削除します。番号を見落とした行は出力されないため、表の全行と照合してください。日付の欠損は null のままにし、近くの行から補いません。

最後のコマンドは第3991号の告示第450号・第452号について、原票の SHA-256、出典、目視で転記した事業所番号と日付、行順、件数の一致を確認します。不一致なら出力を止めます。該当する指定11件と廃止4件だけを notices.py 用の JSONL に変換します。訂正の有無は掲載元で別途確認してください。新しい号の自動取り込みは行いません。作業後は必要な結果だけを残し、作業用ディレクトリを削除します。

## 検証

原票の番号と日付をページ内の行順で比較しました。同じ番号の複数サービスも別の行として数えています。

| 公報と PDF ページ | 用途 | 番号一致 | 番号と日付の一致 |
| --- | --- | ---: | ---: |
| 第3990号 29〜32、第3991号 2〜5 | 形式確認 | 28/28 | 28/28 |
| 第3990号 24・25、第3991号 6〜8 | 未使用ページ | 23/23 | 23/23 |
| 第3986号 14〜18 | 未使用の別月 | 22/22 | 21/22 |

第3986号17ページの1件は日付が読めず保留しました。未使用の45行で日付の誤出力は0件でした。ページの選択やサービスの識別は評価対象外です。市ごとに表の位置が異なり、別のレイアウトには使えません。

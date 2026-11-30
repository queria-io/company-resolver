-- edinet.main.mart_companies (EDINET コードリスト) を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 法人番号のある提出者だけ。同じ法人番号の提出者が複数あれば資本金の大きいほう。資本金の無い提出者は 0
-- (資本金の単位は EDINET コードリストのまま)
SELECT corporate_number, coalesce(max(capital), 0) AS capital
FROM edinet.main.mart_companies
WHERE corporate_number IS NOT NULL
GROUP BY corporate_number

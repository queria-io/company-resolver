-- edinet.main.mart_companies (EDINET コードリスト) を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 法人番号のある内国法人の提出者だけ。資本金は EDINET コードリストの単位 (百万円) のまま。外国法人の資本金は
-- 同じ単位と限らないので使わない。同じ法人番号の提出者が複数あれば資本金の大きいほう。資本金の無い提出者は 0
SELECT corporate_number AS legal_entity_number, coalesce(max(capital), 0) AS capital
FROM edinet.main.mart_companies
WHERE corporate_number IS NOT NULL AND submitter_type LIKE '内国法人%'
GROUP BY corporate_number

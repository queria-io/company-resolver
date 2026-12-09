-- invoice_issuers.invoices.issuers を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 法人の行だけ (登録番号は T + 法人番号)。人格のない社団等は法人番号を持たないので引けない
SELECT legal_entity_number, registration_number, registration_date, disposal_date, expire_date, file_date
FROM invoice_issuers.invoices.issuers
WHERE legal_entity_number IS NOT NULL

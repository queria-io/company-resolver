-- edinet.main.mart_companies (EDINET コードリスト) を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 証券コードと法人番号のある提出者だけ。証券コードは EDINET コードリストのまま (4 桁の銘柄コードの後ろに 0 を付けた 5 桁)
SELECT sec_code AS code, corporate_number AS id, filer_name AS name
FROM edinet.main.mart_companies
WHERE sec_code IS NOT NULL AND corporate_number IS NOT NULL

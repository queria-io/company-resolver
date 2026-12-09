-- edinet.filings.companies (EDINET コードリスト) を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 証券コードと法人番号のある提出者だけ。証券コードは EDINET コードリストのまま (4 桁の銘柄コードの後ろに 0 を付けた 5 桁)
SELECT securities_code AS code, legal_entity_number AS id, filer_name AS name
FROM edinet.filings.companies
WHERE securities_code IS NOT NULL AND legal_entity_number IS NOT NULL

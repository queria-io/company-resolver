-- 証券コード (日本) とティッカー (米国) から、その国の会社の ID (日本は法人番号、米国は CIK) を引く表。
-- /v1/securities/{code} の Worker (worker/src/securities.ts) は、code の行グループだけを読む。code の順に並べる
SELECT 'JP' AS country, code, id, name, CAST(NULL AS VARCHAR) AS exchange
FROM {{ ref('stg_edinet_securities') }}
UNION ALL
SELECT 'US' AS country, code, id, name, exchange
FROM {{ ref('stg_us_filings_tickers') }}
ORDER BY code, country, id

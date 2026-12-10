-- us_filings.filings.companies (SEC の提出者の一覧) を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- ティッカーと上場先は同じ順の配列なので、1 ティッカー 1 行に展開する
SELECT unnest(tickers) AS code, cik AS id, name, unnest(exchanges) AS exchange
FROM us_filings.filings.companies
WHERE len(tickers) > 0

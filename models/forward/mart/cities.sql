-- 市区町村の local_government_code と名前。Worker は住所から市区町村を切り出すのに、丸ごと読む
SELECT DISTINCT local_government_code, prefecture, city_and_county
FROM {{ ref('company_names') }}
WHERE city_and_county <> ''
ORDER BY local_government_code

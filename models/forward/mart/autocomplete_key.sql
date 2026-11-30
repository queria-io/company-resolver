-- 候補の検索 (/v1/autocomplete) で前方一致に使う文字列と法人。1 社に、商号の本体、先頭の「〜法人」
-- (一般社団法人・医療法人社団など) を除いた商号の本体、フリガナの 3 つまで。平仮名は片仮名にする (kana_key)。
-- 同じ法人の同じ文字列は商号の行を残す
WITH c AS (
    SELECT corporate_number, {{ kana_key('name') }} AS name_key, {{ kana_key('furigana') }} AS furigana_key
    FROM {{ ref('company_name') }}
),
k AS (
    SELECT corporate_number, name_key AS key, 'name' AS kind FROM c
    UNION ALL
    SELECT corporate_number, regexp_replace(name_key, '^.{0,10}?法人(社団|財団)?', ''), 'name' FROM c
    WHERE regexp_matches(name_key, '^.{0,10}?法人')
    UNION ALL
    SELECT corporate_number, furigana_key, 'furigana' FROM c WHERE furigana_key IS NOT NULL
)
SELECT corporate_number, key, kind FROM k
WHERE key <> ''
QUALIFY row_number() OVER (PARTITION BY corporate_number, key ORDER BY kind = 'furigana') = 1
ORDER BY key, corporate_number

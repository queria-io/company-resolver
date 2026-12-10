-- 候補の検索 (/v1/autocomplete) で前方一致に使う文字列と法人。1 社に、商号の本体、先頭の「〜法人」
-- (一般社団法人・医療法人社団など) を除いた商号の本体、フリガナの 3 つまで。平仮名は片仮名にする (kana_key)。
-- 同じ法人の同じ文字列は商号の行を残す。edinet_capital は EDINET の提出者の資本金 (提出者でない法人は NULL) で、
-- 候補を並べるときに、前半までは提出者を資本金の大きい順に並べるのに使う
WITH c AS (
    SELECT legal_entity_number, {{ kana_key('name') }} AS name_key, {{ kana_key('furigana') }} AS furigana_key
    FROM {{ ref('company_names') }}
),
k AS (
    SELECT legal_entity_number, name_key AS key, 'name' AS kind FROM c
    UNION ALL
    SELECT legal_entity_number, regexp_replace(name_key, '^.{0,10}?法人(社団|財団)?', ''), 'name' FROM c
    WHERE regexp_matches(name_key, '^.{0,10}?法人')
    UNION ALL
    SELECT legal_entity_number, furigana_key, 'furigana' FROM c WHERE furigana_key IS NOT NULL
)
SELECT k.legal_entity_number, k.key, k.kind, CAST(e.capital AS INTEGER) AS edinet_capital
FROM k LEFT JOIN {{ ref('stg_edinet_filers') }} e USING (legal_entity_number)
WHERE k.key <> ''
QUALIFY row_number() OVER (PARTITION BY legal_entity_number, key ORDER BY k.kind = 'furigana') = 1
ORDER BY k.key, k.legal_entity_number

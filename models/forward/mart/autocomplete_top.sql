-- 法人が多い接頭辞 (autocomplete_dense) ごとの、候補の上位 {{ var('autocomplete_top') }} 社。並べ方は autocomplete_leaf と同じで、
-- EDINET の提出者を先に資本金の大きい順、次に前方一致した文字列 (key) の短い順、商号をフリガナより先、法人番号の順。
-- 1 社は最も前に並ぶ文字列の 1 行だけ
WITH p AS (
    SELECT d.prefix, k.corporate_number, k.key, k.kind, k.edinet_capital
    FROM {{ ref('autocomplete_key') }} k,
        range(1, least(length(k.key), {{ var('autocomplete_prefix_length') }}) + 1) r(l),
        {{ ref('autocomplete_dense') }} d
    WHERE d.prefix = left(k.key, r.l)
    QUALIFY row_number() OVER (
        PARTITION BY d.prefix, k.corporate_number ORDER BY length(k.key), k.kind = 'furigana', k.key) = 1
),
ranked AS (
    SELECT *, row_number() OVER (
        PARTITION BY prefix
        ORDER BY edinet_capital DESC NULLS LAST, length(key), kind = 'furigana', corporate_number) AS rank
    FROM p
    QUALIFY rank <= {{ var('autocomplete_top') }}
)
SELECT r.prefix, r.rank, r.key, r.kind, r.corporate_number, r.edinet_capital, c.name, c.furigana, c.lg_code, c.street_number
FROM ranked r JOIN {{ ref('company_name') }} c USING (corporate_number)
ORDER BY r.prefix, r.rank

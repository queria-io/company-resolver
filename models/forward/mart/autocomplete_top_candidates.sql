-- 法人が多い接頭辞 (autocomplete_dense_prefixes) ごとの候補。Worker が limit 件を選べるように、前方一致した文字列 (key) の短い順
-- (商号をフリガナより先、法人番号の順) の上位 {{ var('autocomplete_top') }} 社と、EDINET の提出者の資本金の大きい順の
-- 上位 {{ var('autocomplete_top') }} 社を持つ。rank は短い順の順位。1 社は最も前に並ぶ文字列の 1 行だけ
WITH p AS (
    SELECT d.prefix, k.legal_entity_number, k.key, k.kind, k.edinet_capital
    FROM {{ ref('autocomplete_keys') }} k,
        range(1, least(length(k.key), {{ var('autocomplete_prefix_length') }}) + 1) r(l),
        {{ ref('autocomplete_dense_prefixes') }} d
    WHERE d.prefix = left(k.key, r.l)
    QUALIFY row_number() OVER (
        PARTITION BY d.prefix, k.legal_entity_number ORDER BY length(k.key), k.kind = 'furigana', k.key) = 1
),
ranked AS (
    SELECT *,
        row_number() OVER (PARTITION BY prefix ORDER BY length(key), kind = 'furigana', legal_entity_number) AS rank,
        row_number() OVER (
            PARTITION BY prefix
            ORDER BY edinet_capital DESC NULLS LAST, length(key), kind = 'furigana', legal_entity_number) AS filer_rank
    FROM p
    QUALIFY rank <= {{ var('autocomplete_top') }}
        OR (edinet_capital IS NOT NULL AND filer_rank <= {{ var('autocomplete_top') }})
)
SELECT r.prefix, r.rank, r.key, r.kind, r.legal_entity_number, r.edinet_capital, c.name, c.furigana, c.local_government_code, c.street_number
FROM ranked r JOIN {{ ref('company_names') }} c USING (legal_entity_number)
ORDER BY r.prefix, r.rank

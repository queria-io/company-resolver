-- 法人が多くない接頭辞から引く候補。文字列 (key) ごとに、先頭から autocomplete_dense に無い最も短い接頭辞を leaf にする。
-- 入力が autocomplete_dense に無ければ、入力の同じ規則の接頭辞の leaf の行だけで候補が揃う
-- (入力で始まる文字列の leaf は、どれも入力の leaf と同じ)。文字列の全体が autocomplete_dense にある行は持たない
-- (その文字列で始まる入力は autocomplete_top で答える)。Worker は leaf の shard のファイルを丸ごと読む
WITH k AS (
    SELECT k.corporate_number, k.key, k.kind, k.edinet_capital, coalesce(max(r.l) FILTER (WHERE d.prefix IS NOT NULL), 0) AS dense_length
    FROM {{ ref('autocomplete_key') }} k
    CROSS JOIN range(1, least(length(k.key), {{ var('autocomplete_prefix_length') }}) + 1) r(l)
    LEFT JOIN {{ ref('autocomplete_dense') }} d ON d.prefix = left(k.key, r.l)
    GROUP BY ALL
)
SELECT left(k.key, k.dense_length + 1) AS leaf, k.key, k.kind, k.corporate_number, k.edinet_capital, c.name, c.furigana, c.lg_code, c.street_number
FROM k JOIN {{ ref('company_name') }} c USING (corporate_number)
WHERE k.dense_length < length(k.key)
ORDER BY leaf, k.edinet_capital DESC NULLS LAST, length(k.key), k.kind = 'furigana', k.corporate_number

-- 共通でない bigram (出現する法人が national_rows 以下) ごとの法人。Worker は bigram の shard のファイルを丸ごと読む
-- (shard は worker/scripts/build-data.mjs が作る)
SELECT p.g, p.local_government_code, p.legal_entity_number, c.legal_form, c.core, c.name, c.former, c.town
FROM {{ ref('postings') }} p
JOIN {{ ref('grams') }} gr USING (g)
JOIN {{ ref('company_cores') }} c USING (legal_entity_number, core)
WHERE gr.common_id IS NULL
ORDER BY p.g, p.local_government_code, p.legal_entity_number, c.former NULLS FIRST

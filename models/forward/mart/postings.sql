-- 商号 (旧商号を含む) の本体の bigram ごとの法人。gram の出現数と、rare_postings・common_postings の元。
-- 今の商号と旧商号に同じ bigram があれば、本体ごとに 1 行ずつ持つ
SELECT DISTINCT g, local_government_code, legal_entity_number, core
FROM (SELECT unnest({{ bigrams('core') }}) AS g, local_government_code, legal_entity_number, core FROM {{ ref('company_cores') }})
ORDER BY g, local_government_code, legal_entity_number, core

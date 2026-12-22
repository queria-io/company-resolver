-- SDB が完全一致と全文検索の両方の入力に使う。旧商号の行も含む。
SELECT core, local_government_code, legal_entity_number, legal_form, name, former, town
FROM {{ ref('company_cores') }}
ORDER BY core, local_government_code, legal_entity_number, former NULLS FIRST

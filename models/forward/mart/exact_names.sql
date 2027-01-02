-- 旧商号や旧所在地を現在の法人に誤って確定しないため、別法人の過去の組と突き合わせる。
WITH past AS (
    SELECT {{ core_name('nfc_normalize(name)') }} AS core, {{ legal_form('nfc_normalize(name)') }} AS legal_form,
        local_government_code, min(legal_entity_number) AS first_id,
        max(legal_entity_number) AS last_id
    FROM {{ ref('historical_names') }}
    GROUP BY 1, 2, 3
)
SELECT c.core, c.local_government_code, c.legal_entity_number, c.legal_form, c.name, c.former, c.town,
    coalesce(p.first_id <> c.legal_entity_number OR p.last_id <> c.legal_entity_number, false)
        AS historical_conflict
FROM {{ ref('company_cores') }} c
LEFT JOIN past p ON c.core = p.core AND c.local_government_code = p.local_government_code
    AND c.legal_form IS NOT DISTINCT FROM p.legal_form
ORDER BY c.core, c.local_government_code, c.legal_entity_number, c.former NULLS FIRST

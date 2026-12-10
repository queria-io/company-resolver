-- 法人ごとの商号の本体・法人格・local_government_code・商号と、旧商号で引くための行。正引きの索引 (exact_names・rare_postings・common_postings) の元。
-- 旧商号の行は、本体と法人格を旧商号から作り、商号 (name) と local_government_code は今のものにして、former に旧商号を入れる。
-- 本体と法人格が今の商号か別の旧商号と同じ行は 1 つにする (今の商号の行を残す)
WITH n AS (
    SELECT legal_entity_number, name AS key_name, NULL AS former FROM {{ ref('company_names') }}
    UNION ALL
    SELECT legal_entity_number, name, name FROM {{ ref('former_names') }}
)
SELECT n.legal_entity_number,
    {{ core_name('n.key_name') }} AS core,
    {{ legal_form('n.key_name') }} AS legal_form,
    c.local_government_code, c.name, n.former, c.town
FROM n JOIN {{ ref('company_names') }} c USING (legal_entity_number)
WHERE {{ core_name('n.key_name') }} <> ''
QUALIFY row_number() OVER (PARTITION BY n.legal_entity_number, core, legal_form ORDER BY n.former NULLS FIRST) = 1
ORDER BY legal_entity_number, former NULLS FIRST

-- 閉鎖した法人を、商号の本体で引く表。現存する法人だけで 1 件に決まらない入力のときに、Worker が商号の同じ行を候補に加える。
-- 近い商号の検索と旧商号の照合には使わない (exact_names に入れない)
SELECT {{ core_name('name') }} AS core, local_government_code, legal_entity_number,
    {{ legal_form('name') }} AS legal_form, name, town, close_date, successor_legal_entity_number
FROM {{ ref('closed_company_names') }}
WHERE {{ core_name('name') }} <> ''
ORDER BY core, local_government_code, legal_entity_number

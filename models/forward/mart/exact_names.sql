-- 正規化した商号の本体が同じ法人。Worker は入力の商号の本体の shard のファイルを丸ごと読み、
-- 商号が一致する法人が 1 件に決まれば bigram の索引を引かずに答える (shard は worker/scripts/build-data.mjs が作る)。
-- 旧商号の本体の行も含む (former が旧商号)
SELECT core, local_government_code, legal_entity_number, legal_form, name, former, town
FROM {{ ref('company_cores') }}
ORDER BY core, local_government_code, legal_entity_number, former NULLS FIRST

-- 前方一致する法人が多い接頭辞 (autocomplete_leaf_companies 社を超えるもの)。この接頭辞の候補は autocomplete_top_candidates に
-- 前もって並べておく。接頭辞は {{ var('autocomplete_prefix_length') }} 文字まで。Worker は丸ごと読み、入力がこれに
-- 含まれるかで autocomplete_top_candidates と autocomplete_leaf_candidates のどちらを読むかを決める
SELECT left(k.key, r.l) AS prefix
FROM {{ ref('autocomplete_keys') }} k, range(1, least(length(k.key), {{ var('autocomplete_prefix_length') }}) + 1) r(l)
GROUP BY prefix
HAVING count(DISTINCT k.legal_entity_number) > {{ var('autocomplete_leaf_companies') }}
ORDER BY prefix

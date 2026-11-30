-- 前方一致する法人が多い接頭辞 (autocomplete_leaf_companies 社を超えるもの)。この接頭辞の候補は autocomplete_top に
-- 前もって並べておく。接頭辞は {{ var('autocomplete_prefix_length') }} 文字まで。Worker は丸ごと読み、入力がこれに
-- 含まれるかで autocomplete_top と autocomplete_leaf のどちらを読むかを決める
SELECT left(k.key, r.l) AS prefix
FROM {{ ref('autocomplete_key') }} k, range(1, least(length(k.key), {{ var('autocomplete_prefix_length') }}) + 1) r(l)
GROUP BY prefix
HAVING count(DISTINCT k.corporate_number) > {{ var('autocomplete_leaf_companies') }}
ORDER BY prefix

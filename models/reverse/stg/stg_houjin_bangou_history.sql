-- houjin_bangou.main.mart_houjin_bangou_history を読む。Queria の公開データセットの表をこのデータセットの raw とみなす
SELECT * RENAME (
    corporate_number AS legal_entity_number, prefecture_name AS prefecture, city_name AS city_and_county,
    lg_code AS local_government_code, post_code AS postal_code,
    successor_corporate_number AS successor_legal_entity_number
)
FROM houjin_bangou.main.mart_houjin_bangou_history

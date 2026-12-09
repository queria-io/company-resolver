-- houjin_bangou.legal_entities.legal_entity_number_changes を読む。Queria の公開データセットの表をこのデータセットの raw とみなす
SELECT * RENAME (name_kana AS furigana)
FROM houjin_bangou.legal_entities.legal_entity_number_changes

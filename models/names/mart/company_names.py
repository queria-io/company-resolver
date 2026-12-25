"""現存する法人ごとの商号とフリガナを NFKC で正規化し、本店所在地の町字の番号 (town) を作る (lib/company_text.py)"""
from company_text import normalized


def model(dbt, session):
    return normalized(session.sql("""
        SELECT legal_entity_number, name, prefecture, city_and_county,
            local_government_code, nullif(name_kana, '') AS furigana,
            street_number
        FROM houjin_bangou.legal_entities.legal_entity_numbers
        WHERE NOT is_closed
    """).to_arrow_table(), ("name", "furigana"))

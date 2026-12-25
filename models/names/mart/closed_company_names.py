"""登記記録が閉鎖された法人ごとの商号を NFKC で正規化し、本店所在地の町字の番号 (town) を作る (lib/company_text.py)。
商号と所在地は閉鎖された時点のもの"""
from company_text import normalized


def model(dbt, session):
    return normalized(session.sql("""
        SELECT legal_entity_number, name, local_government_code, street_number,
            close_date, successor_legal_entity_number
        FROM houjin_bangou.legal_entities.legal_entity_numbers
        WHERE is_closed AND name IS NOT NULL
    """).to_arrow_table(), ("name",))

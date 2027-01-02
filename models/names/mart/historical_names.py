"""商号と市区町村の組を変更前の同じ履歴行から取得する。訂正時は変更届の旧商号と市区町村が裏付ける場合に限る。"""

import pyarrow.compute as pc


def model(dbt, session):
    rows = session.sql("""
        WITH h AS (
            SELECT legal_entity_number, name, local_government_code, is_latest,
                lead(correct) OVER w AS next_correct,
                lead(process) OVER w AS next_process,
                lead(previous_name) OVER w AS next_previous_name,
                lead(name) OVER w AS next_name,
                lead(local_government_code) OVER w AS next_city
            FROM houjin_bangou.legal_entities.legal_entity_number_changes
            WINDOW w AS (PARTITION BY legal_entity_number ORDER BY history_seq)
        )
        SELECT DISTINCT legal_entity_number, name, local_government_code FROM h
        WHERE NOT is_latest AND (coalesce(next_correct, '0') <> '1'
                OR (next_process = '11' AND next_previous_name = name AND next_city = local_government_code))
            AND name IS NOT NULL AND local_government_code IS NOT NULL
            AND (next_name IS DISTINCT FROM name OR next_city IS DISTINCT FROM local_government_code)
        ORDER BY legal_entity_number, name, local_government_code
    """).to_arrow_table()
    return rows.set_column(1, "name", pc.utf8_normalize(rows["name"], "NFKC"))

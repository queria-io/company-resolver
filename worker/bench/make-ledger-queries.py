"""国税庁の法人番号の台帳が更新されたときに答えが変わる企業から、bench/ledger.ts に渡す問い合わせ (JSONL) を作る。

usage (リポジトリの直下で): uv run python worker/bench/make-ledger-queries.py <更新前の日付> <更新後の日付> <out.jsonl> [<houjin_bangou の DuckLake>]
  例: uv run python worker/bench/make-ledger-queries.py 2026-11-30 2026-12-24 /tmp/ledger.jsonl

変更履歴 (legal_entity_number_changes) から 2 つの日付の時点の状態を求め、更新前の商号と本店所在地を入力にする。
1 行に { "change": 変化の種類, "before": 更新前の法人番号, "truth": 更新後の正解の法人番号, "name": 商号, "address": 住所 }。
  merged:    合併で閉鎖した。正解は承継先 (承継先も閉鎖していれば、その先) の現存する法人
  closed:    承継先の記録がなく閉鎖した。正解になる現存の法人は無い (truth は null)
  renamed:   商号が変わった。正解は同じ法人
  moved:     本店が別の市区町村に移った (商号も変わった場合を含む)。正解は同じ法人
  same_name: 本人は変わらず、同じ市区町村に同じ商号の別の法人が増えた。正解は同じ法人
renamed と moved は、法人番号のハッシュの順に SAMPLE 件まで。ほかは全件
"""
import json
import sys
from datetime import date

import duckdb

CATALOG = "ducklake:https://data.queria.io/datasets/queria/houjin_bangou/metadata.db"
SAMPLE = 1000

# その日までに公表された最後の行
STATE = """
    CREATE TEMP TABLE {table} AS
    SELECT legal_entity_number AS id, name, local_government_code AS city,
        prefecture || city_and_county || coalesce(street_number, '') AS address,
        close_date IS NOT NULL AS closed, successor_legal_entity_number AS successor
    FROM h.legal_entities.legal_entity_number_changes
    WHERE update_date <= DATE '{day}' AND name IS NOT NULL
    QUALIFY row_number() OVER (PARTITION BY legal_entity_number ORDER BY history_seq DESC) = 1
"""

QUERIES = f"""
    WITH RECURSIVE heir AS (
        SELECT a.id, a.successor, 1 AS depth
        FROM after a JOIN before b USING (id)
        WHERE a.closed AND NOT b.closed AND a.successor IS NOT NULL
        UNION ALL
        SELECT heir.id, a.successor, depth + 1
        FROM heir JOIN after a ON a.id = heir.successor
        WHERE a.closed AND a.successor IS NOT NULL AND depth < 10
    ),
    living_heir AS (
        SELECT heir.id, heir.successor AS truth FROM heir JOIN after a ON a.id = heir.successor WHERE NOT a.closed
    ),
    arrived AS (
        SELECT a.id, a.name, a.city FROM after a LEFT JOIN before b USING (id)
        WHERE NOT a.closed AND (b.id IS NULL OR b.closed OR (a.name, a.city) IS DISTINCT FROM (b.name, b.city))
    ),
    changed AS (
        SELECT b.id, b.name, b.address, t.truth,
            CASE WHEN a.closed AND a.successor IS NOT NULL THEN 'merged'
                WHEN a.closed THEN 'closed'
                WHEN a.city IS DISTINCT FROM b.city THEN 'moved'
                WHEN a.name <> b.name THEN 'renamed'
                WHEN EXISTS (FROM arrived n WHERE n.name = b.name AND n.city = b.city AND n.id <> b.id) THEN 'same_name'
            END AS change
        FROM before b JOIN after a USING (id) LEFT JOIN living_heir t USING (id)
        WHERE NOT b.closed AND b.city IS NOT NULL
    )
    SELECT change, id AS before, CASE WHEN change IN ('merged', 'closed') THEN truth ELSE id END AS truth, name, address
    FROM changed
    WHERE change IS NOT NULL
    QUALIFY change NOT IN ('renamed', 'moved') OR row_number() OVER (PARTITION BY change ORDER BY md5(id)) <= {SAMPLE}
    ORDER BY change, id
"""


def main(before: str, after: str, out: str, catalog: str = CATALOG) -> None:
    con = duckdb.connect()
    con.execute(f"ATTACH '{catalog.replace(chr(39), chr(39) * 2)}' AS h (READ_ONLY)")
    for table, day in (("before", before), ("after", after)):
        con.execute(STATE.format(table=table, day=date.fromisoformat(day)))
    result = con.execute(QUERIES)
    keys = [c[0] for c in result.description]
    with open(out, "w") as f:
        f.writelines(json.dumps(dict(zip(keys, row)), ensure_ascii=False) + "\n" for row in result.fetchall())


if __name__ == "__main__":
    main(*sys.argv[1:5])

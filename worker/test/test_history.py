"""Run with uv run python worker/test/test_history.py at the repository root."""

import runpy
import unittest
from pathlib import Path

import duckdb
import jinja2


class HistoryTest(unittest.TestCase):
    def test_history_pair(self):
        db = duckdb.connect()
        self.addCleanup(db.close)
        db.execute("""
            ATTACH ':memory:' AS houjin_bangou;
            CREATE SCHEMA houjin_bangou.legal_entities;
            CREATE TABLE houjin_bangou.legal_entities.legal_entity_number_changes AS
            SELECT * FROM (VALUES
              ('a',1,false,'株式会社サンプル','01','01','0',NULL),
              ('a',2,false,'株式会社新社','01','11','1','株式会社サンプル'),
              ('a',3,true,'株式会社新社','02','12','0',NULL),
              ('b',1,false,'誤記','01','01','0',NULL),
              ('b',2,true,'訂正','01','11','1',NULL)
            ) h(legal_entity_number,history_seq,is_latest,name,local_government_code,
                process,correct,previous_name);
            CREATE TABLE company_cores AS SELECT * FROM (VALUES
              ('a','サンプル','01','株式会社'),
              ('c','サンプル','01','株式会社'),
              ('d','サンプル','02','株式会社'),
              ('e','サンプル','01','有限会社'),
              ('f','誤記','01',NULL),
              ('g','新社','01','株式会社')
            ) c(legal_entity_number,core,local_government_code,legal_form);
            ALTER TABLE company_cores ADD COLUMN name VARCHAR;
            ALTER TABLE company_cores ADD COLUMN town INTEGER;
            ALTER TABLE company_cores ADD COLUMN former VARCHAR;
        """)
        model = runpy.run_path("models/names/mart/historical_names.py")["model"]
        db.register("historical_names", model(None, db))
        template = jinja2.Template(
            Path("macros/normalize.sql").read_text()
            + Path("models/forward/mart/exact_names.sql").read_text()
        )
        result = db.sql(template.render(ref=lambda name: name)).fetchall()
        self.assertEqual(len(result), 6)
        self.assertEqual(sorted(row[2] for row in result if row[-1]), ["c", "g"])


if __name__ == "__main__":
    unittest.main()

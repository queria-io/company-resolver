import json
import runpy
import tempfile
import unittest
import zipfile
from pathlib import Path

MODULE = runpy.run_path(str(Path(__file__).with_name("make-wam-queries.py")))


class SampleTest(unittest.TestCase):
    def test_separate_corporate_addresses_and_exclude_collisions(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "example.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr(
                    "example.csv",
                    """法人番号,法人の名称,法人住所（市区町村）,法人住所（番地以降）,事業所住所
9000000000000,法人甲,○○市,○○町,出力禁止
9000000000000,法人甲,○○市,○○町,別の事業所
8000000000001,法人乙,○○市,○○町,出力禁止
7000000000002,法人丙,○○市,○○町,出力禁止
7000000000002,法人丁,○○市,○○町,出力禁止
1000000000000,不正,○○市,○○町,出力禁止
""",
                )
            rows, counts = MODULE["prepare"]([path], {"8000000000001"}, 10)
            self.assertEqual(
                rows,
                [{"truth": "9000000000000", "name": "法人甲", "address": "○○市○○町"}],
            )
            self.assertEqual(counts["excluded_ids"], 1)
            self.assertEqual(counts["conflicting_ids"], 1)
            self.assertEqual(counts["invalid_number_rows"], 1)
            self.assertNotIn("出力禁止", json.dumps(rows, ensure_ascii=False))


if __name__ == "__main__":
    unittest.main()

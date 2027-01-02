import unittest
from pathlib import Path

from kobe_ocr import extract, scan
from kobe_reviewed import verify


class KobeOCRTest(unittest.TestCase):
    def test_repeated_number_and_split_dates(self):
        cells = [
            {"x": 0.1, "y": 0.1, "text": "２８０００００００１"},
            {"x": 0.66, "y": 0.1, "text": "令和8年11"},
            {"x": 0.66, "y": 0.12, "text": "月 1 日"},
            {"x": 0.1, "y": 0.3, "text": "2800000001"},
            {"x": 0.66, "y": 0.3, "text": "令和8年"},
            {"x": 0.66, "y": 0.32, "text": "10月31日"},
        ]
        rows = extract(reversed(cells))
        self.assertEqual(
            [x["date"] for x in rows["candidates"]], ["2026-11-01", "2026-10-31"]
        )
        self.assertEqual(rows["unpaired_dates"], 0)

    def test_invalid_date_and_other_columns(self):
        result = extract(
            [
                {"x": 0.1, "y": 0.2, "text": "2800000001"},
                {"x": 0.66, "y": 0.2, "text": "令和8年2月30日"},
                {"x": 0.32, "y": 0.2, "text": "2800000002"},
                {"x": 0.66, "y": 0.4, "text": "令和8年3月1日"},
            ]
        )
        self.assertEqual(len(result["candidates"]), 1)
        self.assertIsNone(result["candidates"][0]["date"])
        self.assertEqual(result["unpaired_dates"], 2)

    def test_bad_pages(self):
        with self.assertRaises(ValueError):
            scan(Path("3991gazouka.pdf"), [2, 2], Path("vision"))

    def test_changed_issue(self):
        with self.assertRaises(ValueError):
            verify(b"updated", [])

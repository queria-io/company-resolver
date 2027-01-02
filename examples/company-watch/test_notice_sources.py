import unittest

import kagawa_facts
import osaka_notices


class Notices(unittest.TestCase):
    def test_multiple_services(self):
        text = "③指定年月日 ④サービスの種類 ⑥事業所番号\n③ 令和8年1月1日\n④ 居宅介護・重度訪問介護\n⑥ 2700000000"
        self.assertEqual(
            list(osaka_notices.parse(text, "designated")),
            [
                ("11", "2700000000", "2026-01-01"),
                ("12", "2700000000", "2026-01-01"),
            ],
        )
        for invalid in [
            text.replace("指定", "廃止"),
            text.replace("居宅介護", "不明"),
            text.replace("⑥ 2700000000", ""),
            text + "\n" + text,
        ]:
            with self.assertRaises(ValueError):
                list(osaka_notices.parse(invalid, "designated"))

    def test_closed(self):
        text = "③廃止年月日 ⑥事業所番号\n③ 令和８年１月２日\n④ 就労継続支援（Ｂ型）\n⑥ 2700000000"
        self.assertEqual(
            list(osaka_notices.parse(text, "closed")),
            [("46", "2700000000", "2026-01-02")],
        )

    def test_changed_files_stop(self):
        with self.assertRaises(ValueError):
            list(kagawa_facts.extract(lambda url: b"unexpected"))

    def test_preventive_services_and_incomplete_records(self):
        text = "再開について\n事業所番号\n 訪問看護\n3700000000 介護予防訪問看護 指定 R07/06/01"
        self.assertEqual(
            list(kagawa_facts.parse(text)),
            [("3700000000", "130", "2025-06-01", "resumed")],
        )
        for invalid in [
            text + "\n無断転載禁止",
            text + "\n3700000001 訪問看護",
            text + "\n休止について",
        ]:
            with self.assertRaises(ValueError):
                list(kagawa_facts.parse(invalid))

    def test_suspended(self):
        text = "休止について\n事業所番号\n3700000000 訪問介護 休止 2025/4/1"
        self.assertEqual(
            list(kagawa_facts.parse(text)),
            [("3700000000", "110", "2025-04-01", "suspended")],
        )

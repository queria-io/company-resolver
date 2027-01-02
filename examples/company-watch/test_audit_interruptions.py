import unittest

from audit_interruptions import niigata, takamatsu


class Interruptions(unittest.TestCase):
    def test_actions_do_not_leak_across_sections(self):
        src = """【事業所の再開の届出があった事業所】
 3700000001 居宅介護支援 R08/03/15
【事業所の所在地又は名称の変更の届出があった事業所】
 3700000002 居宅介護支援 R08/04/01
【事業所の休止の届出があった事業所】
      訪問看護
 3700000003         R08/04/01
      介護予防訪問看護
【事業所の失効の届出があった事業所】
 3700000004 訪問介護 R08/04/01
"""
        self.assertEqual(
            list(takamatsu(src)),
            [
                ("3700000001", "430", "resumed", "2026-03-15"),
                ("3700000003", "130", "suspended", "2026-04-01"),
            ],
        )
        for value in ("R08/03/15", "訪問看護", "【事業所の失効の届出があった事業所】"):
            with self.assertRaises(ValueError):
                list(takamatsu(src.replace(value, "")))

    def test_niigata(self):
        src = "廃止・休止・再開事業所情報\n放課後等デイサービス 再開 令和8年11月1日   1550000000"
        self.assertEqual(
            list(niigata(src)), [("1550000000", "63", "resumed", "2026-11-01")]
        )
        for value in [
            src + "\n" + src,
            src.replace(" 再開 ", " 廃止 "),
            src.replace("155", "157"),
        ]:
            with self.assertRaises(ValueError):
                list(niigata(value))

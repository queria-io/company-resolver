import unittest

from osaka import convert


class OsakaTest(unittest.TestCase):
    def setUp(self):
        self.row = {"事業所番号": "2712345678", "実施サービス": "訪問看護;介護予防訪問看護;居宅介護支援",
                    "法人の名称": "株式会社 Ａ", "法人番号": "", "介護サービス事業所名称": "○○"}
        self.owner = {"name": "株式会社A", "legal_entity_number": "9000000000000"}

    def test_keeps_only_explicit_service_codes(self):
        result = list(convert([self.row], [self.owner]))
        self.assertEqual([row["service_code"] for row in result], ["130", "430"])
        self.assertTrue(all(row["legal_entity_number"] == "9000000000000" for row in result))

    def test_rejects_ambiguity(self):
        second = dict(self.owner, legal_entity_number="8000000000001")
        self.assertFalse(list(convert([self.row], [self.owner, second])))
        for name in ("", "別法人"):
            self.assertFalse(list(convert([self.row, dict(self.row, 法人の名称=name)], [self.owner])))
        self.assertFalse(list(convert([dict(self.row, 法人番号="8000000000001")], [self.owner])))

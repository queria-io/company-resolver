import unittest
from local_operators import owner


class OwnerTest(unittest.TestCase):
    def test_requires_unique_local_headquarters_at_the_time(self):
        a = dict(
            legal_entity_number="9000000000000",
            prefecture="○○県",
            city_and_county="□□市",
            available="2026-02-01",
            until_day="",
        )
        b = dict(a, legal_entity_number="8000000000001", prefecture="△△県")
        row = {"法人番号": "", "所在地_連結表記": "○○県□□市"}

        def match(*regs):
            return owner([row], regs, "2026-03-01")

        self.assertEqual(match(a, b), ("9000000000000", "same_city"))
        self.assertIsNone(match(a, dict(b, prefecture="○○県")))
        self.assertIsNone(match(a, dict(b, city_and_county="")))
        self.assertEqual(match(a, dict(b, until_day="2026-03-01"))[1], "unique_name")
        self.assertEqual(match(a, dict(b, available="2026-04-01"))[1], "unique_name")
        row["法人番号"] = "8000000000001"
        self.assertIsNone(match(a))
        self.assertEqual(match(a, b), ("8000000000001", "reported_number"))

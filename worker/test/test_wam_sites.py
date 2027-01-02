import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
from wam_sites import pairs


class SiteTest(unittest.TestCase):
    def test_site_address_is_not_the_registered_address(self):
        row = dict(法人番号="1", 法人の名称="株式会社○○", 事業所の名称="○○営業所")
        row.update({
            "法人住所（市区町村）": "○○市",
            "法人住所（番地以降）": "",
            "事業所住所（市区町村）": "□□市",
            "事業所住所（番地以降）": "",
        })
        same = {**row, "事業所住所（市区町村）": "○○市"}
        self.assertEqual(pairs({"1"}, [same, dict(row, 法人番号="2"), dict(row, 法人の名称="")]), [])
        [(site, operator)] = pairs({"1"}, [row, dict(row, 事業所の名称="別施設")])
        self.assertEqual(site, dict(truth="1", address="□□市", address_kind="site", name="○○営業所"))
        self.assertEqual(operator, dict(site, name="株式会社○○"))


if __name__ == "__main__":
    unittest.main()

import csv
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import care_job
from care_regions import check_code
from refresh_care import CC, HEADER, PUBLISHERS, catalog, gifu_cities, refresh

CODE = "272035"
TODAY = date(2026, 6, 1)


class RefreshTest(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        name, slug, uid, _ = PUBLISHERS[CODE]
        self.resource = {
            "name": "令和8年4月1日時点",
            "id": "a",
            "format": "CSV",
            "last_modified": "2026-05-29T10:00:00",
            "url": f"https://data.bodik.jp/dataset/{uid}/resource/a/download/list.csv",
        }
        self.pkg = {
            "name": slug,
            "id": uid,
            "organization": {"title": name},
            "license_id": "cc-by-40-intl",
            "license_url": CC,
            "resources": [self.resource],
        }
        self.row = "2700000001,例,訪問入浴,例法人,,豊中市\n"
        self.header = ",".join(HEADER) + "\n"
        self.raw = (self.header + self.row * 2).encode()
        self.downloads = 0

    def get(self, url):
        if url == catalog(CODE):
            return json.dumps({"success": True, "result": self.pkg}).encode()
        self.assertEqual(url, self.resource["url"])
        self.downloads += 1
        return self.raw

    def pull(self, old=None, days=0):
        return refresh(CODE, self.root, old, TODAY + timedelta(days=days), get=self.get)

    def test_weekly_recheck_and_catalog_rotation(self):
        old, status = self.pull()
        self.assertEqual(status, "initial")
        self.assertEqual(old["files"][0]["eligible"], 2)
        self.assertEqual(self.pull(old, 6)[1], "unchanged")
        self.assertEqual(self.downloads, 1)
        self.assertEqual(self.pull(old, 7)[1], "verified")
        self.resource.update(id="b", url=self.resource["url"].replace("/a/", "/b/"))
        self.assertEqual(self.pull(old)[1], "updated")
        self.assertEqual(self.downloads, 3)

    def test_rejects_license_host_or_date_change(self):
        self.pkg["license_id"] = "other"
        with self.assertRaisesRegex(ValueError, "license"):
            self.pull()
        self.pkg["license_id"] = "cc-by-40-intl"
        old, _ = self.pull()
        self.resource["name"] = "2026年3月31日現在"
        with self.assertRaisesRegex(ValueError, "backwards"):
            self.pull(old)
        self.resource["url"] = self.resource["url"].replace(
            "bodik.jp", "bodik.jp.invalid"
        )
        with self.assertRaisesRegex(ValueError, "URL"):
            self.pull()
        self.assertEqual(self.downloads, 1)

    def test_replacements_and_partial_csv(self):
        old, _ = self.pull()
        path = self.root / old["files"][0]["filename"]
        before = path.read_bytes()
        self.raw = (self.header + self.row).encode()
        with self.assertRaisesRegex(ValueError, "undated"):
            self.pull(old, 7)
        self.resource["last_modified"] = "2026-06-01"
        with self.assertRaisesRegex(ValueError, "30%"):
            self.pull(old)
        self.raw = b"wrong,wrong\n"
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.pull(old)
        self.assertEqual(path.read_bytes(), before)

    def test_gifu_updates(self):
        self.assertEqual(
            gifu_cities("2026年6月時点 (更新自治体：関ケ原町、岐阜市)", TODAY),
            {"関ヶ原町", "岐阜市"},
        )
        with self.assertRaises(ValueError):
            gifu_cities("2026年5月時点", TODAY)

    def test_coverage_is_by_publisher(self):
        for code in PUBLISHERS:
            check_code(code)
        with self.assertRaises(ValueError):
            check_code("272034")
        row = {
            "kind": "city",
            "name": "例",
            "prefecture_code": "270008",
            "status": "not_found",
            "checked": True,
            "stale": False,
            "rows": 0,
            "conformance": None,
        }
        data = {"as_of": str(TODAY), "regions": {CODE: row, "271004": row}}
        out = care_job.coverage(
            data, {}, {"actions": {"closed": 1}}, {}, {CODE: "failed"}, TODAY
        )
        second, first = csv.DictReader(io.StringIO(out.decode("utf-8-sig")))
        self.assertEqual(first["care_status"], "review")
        self.assertEqual(second["care_status"], "not_monitored")
        self.assertEqual(second["closed"], "1")
        self.assertEqual(second["candidate_rows"], "")

    def test_isolate_and_recover(self):
        args = SimpleNamespace(
            state=self.root,
            watch=None,
            force=False,
            registry=None,
            force_inventory=False,
            quiet=True,
        )
        prior, _ = self.pull()
        care_job.write_json(self.root / (CODE + ".json"), prior)

        def partial(code, *a, **kw):
            if code == CODE:
                raise ValueError("license changed")
            return prior, "unchanged"

        with (
            patch.object(care_job, "refresh", side_effect=partial) as pull,
            patch.object(care_job, "match", return_value={}) as match,
            patch.object(care_job, "inventory", return_value=({"regions": {}}, [])),
            redirect_stderr(io.StringIO()),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(care_job.run(args), 1)
            self.assertNotIn(CODE, match.call_args.args[1])
            self.assertIn("210005", match.call_args.args[1])
            self.assertEqual(care_job.read(self.root / (CODE + ".json")), prior)
            pull.side_effect = None
            pull.return_value = (prior, "unchanged")
            self.assertEqual(care_job.run(args), 0)
            self.assertEqual(
                care_job.read(self.root / "summary.json")["recovered"], [CODE]
            )
            self.assertEqual(
                len((self.root / "runs.jsonl").read_text().splitlines()), 2
            )

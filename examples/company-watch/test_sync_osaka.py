import json
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import notices
from sync_osaka import INDEX, ROOT, update


class Discovery(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.pointer = self.folder / "summary.json"
        self.pages = {}
        self.add("20260430", 12345)
        self.pdf = patch("osaka_notices.subprocess.check_output")
        extractor = self.pdf.start()
        self.addCleanup(self.pdf.stop)
        self.body = (
            "①項目 ③指定年月日 ④サービスの種類 ⑥事業所番号\n"
            "① ○○\n③ 令和8年4月1日\n④ 居宅介護・重度訪問介護\n⑤ ○○\n⑥ 2700000000"
        )
        extractor.return_value = self.body.encode()
        self.extractor = extractor

    def add(self, day, number):
        d = date.fromisoformat(day)
        label = f"令和{d.year - 2018}年{d.month}月{d.day}日発行分"
        url = ROOT + day + ".html"
        annex = ROOT + f"cmsfiles/0000012/{number}/{number}_1.pdf"
        self.pages[INDEX] = (
            self.pages.get(INDEX, b"").replace(b"</html>", b"")
            + (f'大阪市公報<a href="{url}">第1号（{label}）</a></html>').encode()
        )
        self.pages[url] = (
            f"大阪市公報 {label} 指定障害福祉サービス事業者の指定（PDF形式）</a>\n"
            f'<ul><li><a href="{annex}">別紙</a></li></ul></html>'
        ).encode()
        self.pages[annex] = b"%PDF-1.4"
        return url

    def run_sync(self):
        return update(self.folder, self.pages.__getitem__, "2026-06-01")

    def test_addition_repeat_and_compatibility(self):
        result = self.run_sync()
        self.assertEqual(result["new_rows"], 2)
        self.add("20260501", 12346)
        self.extractor.return_value = self.body.replace(
            "2700000000", "2700000001"
        ).encode()
        result = self.run_sync()
        self.assertEqual((result["new_rows"], result["new_annexes"]), (2, 1))
        self.assertEqual(self.run_sync()["new_issues"], 0)
        self.assertEqual(self.extractor.call_count, 2)
        summary = json.loads(self.pointer.read_text())
        self.assertEqual(summary["actions"], {"designated": 4})
        with (self.folder / result["data_file"]).open() as f:
            self.assertEqual(
                len(notices.load(f, {("11", "2700000001")}, date(2026, 6, 1))), 1
            )

    def test_invalid_page_and_pdf_keep_last_success(self):
        result = self.run_sync()
        original = self.pointer.read_bytes()
        url = self.add("20260501", 12346)
        html = self.pages[url]
        self.pages[url] = html.replace("別紙".encode(), b"invalid")
        with self.assertRaises(ValueError):
            self.run_sync()
        self.pages[url] = html
        for invalid in (
            "",
            self.body.replace("居宅介護", "新種"),
            self.body + "\n① ○○",
        ):
            self.extractor.return_value = invalid.encode()
            with self.assertRaises(ValueError):
                self.run_sync()
        self.assertEqual(self.pointer.read_bytes(), original)
        self.extractor.return_value = self.body.encode()
        repeated = self.run_sync()
        self.assertEqual(repeated["new_rows"], 0)
        self.assertEqual(repeated["data_file"], result["data_file"])

    def test_missing_issue_and_broken_snapshot_stop(self):
        self.add("20260501", 12346)
        result = self.run_sync()
        index = self.pages[INDEX]
        self.pages[INDEX] = index[index.rindex("大阪市公報".encode()) :]
        with self.assertRaisesRegex(ValueError, "missing"):
            self.run_sync()
        self.pages[INDEX] = index
        (self.folder / result["data_file"]).write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "corrupt"):
            self.run_sync()

    def test_weekly_replacement_and_recovery(self):
        self.run_sync()
        url = next(k for k in self.pages if k.endswith(".pdf"))
        before = self.pointer.read_bytes()
        original = self.pages[url]
        self.pages[url] = b"%PDF-changed"
        self.run_sync()
        with self.assertRaisesRegex(ValueError, "replaced"):
            update(self.folder, self.pages.__getitem__, "2026-06-08")
        self.assertEqual(before, self.pointer.read_bytes())
        self.assertEqual(
            json.loads((self.folder / "review.json").read_bytes())["url"], url
        )
        self.pages[url] = original
        self.run_sync()
        self.assertFalse((self.folder / "review.json").exists())

    def test_legacy_removed_annex_and_link_change(self):
        self.run_sync()
        url = ROOT + "20260430.html"
        self.pages[url] = "大阪市公報 令和8年4月30日発行分</html>".encode()
        with self.assertRaisesRegex(ValueError, "links changed"):
            update(self.folder, self.pages.__getitem__, "2026-06-01", True)
        state = json.loads(self.pointer.read_bytes())
        del state["issue_sources"], state["audited_on"]
        self.pointer.write_text(json.dumps(state))
        with self.assertRaisesRegex(ValueError, "annex missing"):
            self.run_sync()

    def test_separate_errata_and_replaced_main_pdf(self):
        url = ROOT + "20260430.html"
        main = ROOT + "cmsfiles/0000012/12345/12345.pdf"
        self.pages[main] = b"%PDF-main"
        original = self.pages[url]

        def link(title):
            self.pages[url] = (
                original + f'<a href="{main}">{title}（PDF形式）</a>'.encode()
            )

        self.pages[url] = original.replace(
            "指定障害".encode(), f'<a href="{main}">指定障害'.encode()
        )
        self.run_sync()
        self.pages[main] = b"%PDF-modified"
        with self.assertRaisesRegex(ValueError, "links changed"):
            update(self.folder, self.pages.__getitem__, "2026-06-01", True)
        link("正誤表")
        self.extractor.return_value = "障 害 福 祉".encode()
        with self.assertRaisesRegex(ValueError, "possible correction"):
            self.run_sync()

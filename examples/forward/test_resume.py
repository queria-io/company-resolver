import sqlite3
import unittest
from unittest.mock import patch

from resume import post, resolve


class BatchTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)

    def test_resume(self):
        for mode, size in [("company", 20), ("address", 25)]:
            with self.subTest(mode=mode):
                self.check_resume(mode, size)

    def check_resume(self, mode, size):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        rows = [
            {"name": str(i), "address": str(i % 33), "secret": "omit"}
            for i in range(1000)
        ]
        calls = []
        source = {"version": "1"}

        def single(address):
            if mode == "company":
                return {"status": "candidates", "results": [address["name"]]}
            return {"address": address, "results": [address]}

        def send(url, body):
            items = body["queries" if mode == "company" else "addresses"]
            self.assertLessEqual(len(items), size)
            self.assertNotIn("secret", str(body))
            calls.append(items)
            answers = [single(item) for item in items]
            if len(calls) == 2:
                answers[2] = {"error": "failed"}
            return {"source": source, "results": answers}

        def run():
            return resolve(mode, rows, db, send, lambda _: None)

        first = run()
        self.assertEqual(len(first), 1000)
        self.assertEqual(first[size + 2], {"error": "unresolved"})
        self.assertEqual(len(calls), 1000 // size)
        final = run()
        self.assertEqual(len(calls[-1]), 1)
        self.assertEqual(
            final,
            [
                dict(
                    single(r if mode == "company" else r["address"]),
                    source=source,
                )
                for r in rows
            ],
        )
        self.assertEqual(final, run())
        self.assertEqual(len(calls), 1000 // size + 1)
        rows.reverse()
        with self.assertRaisesRegex(ValueError, "input changed"):
            run()

    def test_interrupted(self):
        rows = [{"name": str(i)} for i in range(21)]
        seen = []

        def send(url, body):
            seen.append(len(body["queries"]))
            if len(seen) == 2:
                raise TimeoutError
            return {
                "source": {"version": "1" if len(seen) == 1 else "2"},
                "results": [
                    {"status": "not_found", "results": []} for _ in body["queries"]
                ],
            }

        with self.assertRaises(TimeoutError):
            resolve("company", rows, self.db, send, lambda _: None)
        with self.assertRaisesRegex(ValueError, "version"):
            resolve("company", rows, self.db, send, lambda _: None)
        self.assertEqual(seen, [20, 1, 1])

    def test_bad_count(self):
        with self.assertRaisesRegex(ValueError, "count"):
            resolve(
                "address",
                [{"address": "東京"}],
                self.db,
                lambda *_: {"source": {"version": "1"}, "results": []},
            )

    @patch.dict("os.environ", {"QUERIA_DEVELOPER_KEY": "test-only"})
    @patch("urllib.request.urlopen")
    def test_request(self, send):
        send.return_value.__enter__.return_value.read.return_value = b"{}"
        post("https://example.org", {"queries": [{"name": "例"}]})
        request = send.call_args.args[0]
        self.assertEqual(request.get_header("Authorization"), "Bearer test-only")
        self.assertEqual(request.full_url, "https://example.org/v1/forward/batch")
        self.assertNotIn("Authorization", request.headers)
        self.assertNotIn(b"test-only", request.data)

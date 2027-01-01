import hashlib
import hmac
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import watch

N = "0000000000001"
M = "0000000000002"


def versions(count):
    return [{"id": str(i), "created_at": ""} for i in reversed(range(count))]


class WatchTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "watch.sqlite"
        self.db = watch.database(self.path)
        self.addCleanup(lambda: self.db.close())
        mock = patch("watch.cli")
        self.cli = mock.start()
        self.addCleanup(mock.stop)

    def events(self):
        return [
            json.loads(r[0])
            for r in self.db.execute("SELECT body FROM events ORDER BY rowid")
        ]

    def test_public_owner(self):
        self.cli.side_effect = [versions(1), [{"number": N, "present": False}]]
        self.assertEqual(watch.sync(self.db, {N}), 0)
        listing, query = self.cli.call_args_list
        self.assertEqual(listing.args, ("dataset", "versions", "queria/houjin_bangou"))
        self.assertEqual(
            query.args, ("sql", "-", "--datasets", "queria/houjin_bangou@0 as h")
        )
        self.assertIn(N, query.kwargs["sql"])

    def test_recovery(self):
        self.cli.return_value = versions(31)

        def read(version, numbers):
            if version == "12":
                raise TimeoutError
            return {N: {"name": version}}

        with patch("watch.snapshot", side_effect=read), self.assertRaises(TimeoutError):
            watch.sync(self.db, {N}, "0")
        self.assertEqual(len(self.events()), 11)
        self.db.close()
        self.db = watch.database(self.path)
        with patch("watch.snapshot", side_effect=lambda v, ns: {N: {"name": v}}):
            self.assertEqual(watch.sync(self.db, {N}), 19)
            self.assertEqual(watch.sync(self.db, {N}), 0)
        events = self.events()
        self.assertEqual(len({e["id"] for e in events}), 30)
        self.assertEqual(
            [(e["before"]["name"], e["after"]["name"]) for e in events],
            [(str(i), str(i + 1)) for i in range(30)],
        )
        self.cli.return_value = versions(5)
        with self.assertRaisesRegex(ValueError, "Checkpoint"):
            watch.sync(self.db, {N})

    def test_subscriptions(self):
        self.cli.return_value = versions(2)
        with patch("watch.snapshot", return_value={N: None}):
            self.assertEqual(watch.sync(self.db, {N}), 0)
        with patch("watch.snapshot", return_value={M: {"name": "a"}}):
            self.assertEqual(watch.sync(self.db, {M}), 0)
        self.cli.return_value = versions(3)
        with patch("watch.snapshot", return_value={N: None, M: {"name": "b"}}):
            self.assertEqual(watch.sync(self.db, {M, N}), 1)
        self.assertEqual(self.events()[0]["legal_entity_number"], M)

    def test_correction_merger_withdrawal(self):
        self.cli.return_value = versions(6)
        states = [
            None,
            {"name": "a"},
            {"name": "a"},
            {"name": "b", "correct": "1"},
            {"name": "b", "is_closed": True, "successor_legal_entity_number": M},
            None,
        ]
        with patch("watch.snapshot", side_effect=[{N: r} for r in states]):
            watch.sync(self.db, {N}, "0")
        a, b, c, d = self.events()
        self.assertEqual(a["type"], "appeared")
        self.assertIn("correct", b["fields"])
        self.assertEqual(c["after"]["successor_legal_entity_number"], M)
        self.assertEqual(d["type"], "missing")
        self.assertIsNone(d["after"])

    def test_bad_input(self):
        for numbers in (set(), {"1' OR true"}, {"１" * 13}):
            with self.assertRaises(ValueError):
                watch.sync(self.db, numbers)
        self.cli.assert_not_called()
        for rows in ([], [{"number": N}] * 2):
            self.cli.return_value = rows
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                watch.snapshot("1", {N})

    @patch.dict(
        os.environ, WATCH_URL="https://example.invalid/watch", WATCH_SECRET="test"
    )
    @patch("watch.http.client.HTTPSConnection")
    def test_retry(self, connect):
        self.cli.return_value = versions(3)
        with patch(
            "watch.snapshot", side_effect=[{N: None}, {N: {"name": "法人"}}, {N: None}]
        ):
            watch.sync(self.db, {N}, "0")
        client = connect.return_value
        for status in [302, 503]:
            client.getresponse.return_value.status = status
            with self.assertRaises(RuntimeError):
                watch.deliver(self.db)
        client.getresponse.side_effect = TimeoutError
        with self.assertRaises(RuntimeError):
            watch.deliver(self.db)
        client.getresponse.side_effect = None
        client.getresponse.return_value.status = 204
        watch.deliver(self.db)
        watch.deliver(self.db)
        first, second = self.events()
        self.assertEqual(
            [c.args[3]["Idempotency-Key"] for c in client.request.call_args_list],
            [first["id"]] * 4 + [second["id"]],
        )
        for call in client.request.call_args_list:
            _, _, body, h = call.args
            expected = hmac.new(
                b"test", h["X-Timestamp"].encode() + b"." + body, hashlib.sha256
            ).hexdigest()
            self.assertEqual(h["X-Signature"], "sha256=" + expected)
        with self.assertRaises(ValueError):
            watch.post("http://example.invalid", "test", "id", b"")

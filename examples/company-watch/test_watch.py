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

    def run_command(self, *args):
        with (
            patch("sys.argv", ["watch.py", "--db", str(self.path), *args]),
            patch("builtins.print") as output,
        ):
            watch.main()
            return [call.args[0] for call in output.call_args_list]

    def test_management(self):
        self.cli.return_value = versions(1)
        path = self.path.with_suffix(".txt")
        path.write_text(N + "\n" + M + "\n" + N)
        with patch("watch.snapshot", return_value={N: None, M: None}):
            self.assertEqual(self.run_command("add", str(path)), [0])
        self.assertEqual(self.run_command("list"), [N, M])
        path.write_text(M)
        self.run_command("remove", str(path))
        self.assertEqual(self.run_command("list"), [N])
        self.cli.return_value = versions(2)
        with patch("watch.snapshot", return_value={N: {"name": "法人"}}) as read:
            self.assertEqual(self.run_command("sync"), [1])
            read.assert_called_once_with("1", {N})
        event = self.events()[0]
        self.assertEqual(self.run_command("failures"), [])
        with self.db:
            self.db.execute("UPDATE events SET attempts=2")
        self.assertEqual(
            json.loads(self.run_command("failures")[0]),
            {"id": event["id"], "attempts": 2},
        )
        path.write_text(N)
        self.run_command("remove", str(path))
        self.assertEqual(self.run_command("sync"), [0])
        self.assertEqual(
            json.loads(self.run_command("events", "--id", event["id"])[0]), event
        )

    def test_history(self):
        self.cli.return_value = versions(6)
        a, b, c = ({"name": x} for x in "abc")
        states = [
            a,
            dict(a, _history=[a, b]),
            dict(a, _history=[b, a]),
            dict(a, _history=[b, a, c, a]),
            dict(a, _history=[b, a, c]),
            dict(b, _history=[b, a, c, b]),
        ]
        with patch("watch.snapshot", side_effect=[{N: r} for r in states]):
            self.assertEqual(watch.sync(self.db, {N}, "0"), 3)
            self.assertEqual(watch.sync(self.db, {N}), 0)
        first, second, third = self.events()
        self.assertEqual(first["fields"], [])
        self.assertEqual(first["before"], first["after"])
        self.assertEqual(first["history"]["added"], [c, a])
        self.assertEqual(second["history"]["removed"], [a])
        self.assertEqual(third["fields"], ["name"])
        self.assertEqual(third["after"], b)

    def test_signed_receipt(self):
        import sqlite3
        import time

        from receive import receive

        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        old = watch.event(
            N, None, {"is_closed": True, "successor_legal_entity_number": M}, "0", "1"
        )
        newer = watch.event(N, old["after"], None, "1", "2")

        def apply(event, now=None, key=None, tamper=False):
            stamp = str(now or int(time.time()))
            body = json.dumps(event).encode()
            signature = (
                "sha256="
                + hmac.digest(b"test", stamp.encode() + b"." + body, "sha256").hex()
            )
            return receive(
                db,
                "test",
                stamp,
                signature,
                key or event["id"],
                body + b" " if tamper else body,
            )

        with self.assertRaises(ValueError):
            apply(old, 1)
        with self.assertRaises(ValueError):
            apply(old, tamper=True)
        with self.assertRaises(ValueError):
            apply(old, key="wrong")
        self.assertTrue(apply(old))
        self.assertEqual(db.execute("SELECT number FROM companies").fetchall(), [(N,)])
        db.execute(
            "CREATE TRIGGER stop BEFORE UPDATE ON companies BEGIN SELECT RAISE(ABORT, 'write failed'); END"
        )
        with self.assertRaises(sqlite3.IntegrityError):
            apply(newer)
        self.assertEqual(db.execute("SELECT count(*) FROM inbox").fetchone(), (1,))
        db.execute("DROP TRIGGER stop")
        self.assertTrue(apply(newer))
        self.assertFalse(apply(old))
        self.assertEqual(
            db.execute("SELECT data FROM companies").fetchall(), [("null",)]
        )
        self.assertEqual(db.execute("SELECT count(*) FROM inbox").fetchone(), (2,))

    def test_snapshot_history_types(self):
        self.cli.return_value = [
            {
                **dict.fromkeys(watch.COLUMNS),
                "number": N,
                "present": True,
                "records": '[{"name":"a"}]',
            }
        ]
        self.assertEqual(watch.snapshot("0", {N})[N]["_history"], [{"name": "a"}])
        self.cli.return_value[0]["records"] = [{"name": "b"}]
        self.assertEqual(watch.snapshot("1", {N})[N]["_history"], [{"name": "b"}])

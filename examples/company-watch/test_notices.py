import hashlib
import hmac
import json
import sqlite3
import time
import unittest
from datetime import date

import notices
import receive
import watch


class TestNotices(unittest.TestCase):
    def setUp(self):
        self.db = watch.database(":memory:")
        self.addCleanup(self.db.close)
        self.inbox = sqlite3.connect(":memory:")
        self.addCleanup(self.inbox.close)

    def queue(self, *rows, day="2026-06-30"):
        return notices.sync(
            self.db,
            {("110", "0112345678")},
            map(json.dumps, rows),
            date.fromisoformat(day),
        )

    def fact(self, **kw):
        r = dict(
            service_code="110",
            establishment_number="0112345678",
            action="suspended",
            effective_on="2026-03-01",
            published_on="2026-04-02",
            attribution="example",
            source_url="https://example.org/test",
            source_sha256="a" * 64,
        )
        return {**r, **kw}

    def test_eligibility(self):
        self.assertEqual(self.queue(self.fact(), day="2026-04-01"), 0)
        self.assertEqual(
            self.queue(
                self.fact(service_code="130"), self.fact(effective_on="2026-07-01")
            ),
            0,
        )
        self.assertEqual(self.queue(self.fact(), self.fact()), 1)
        self.assertEqual(self.queue(self.fact(source_sha256="b" * 64)), 0)
        with self.assertRaises(ValueError):
            self.queue(self.fact(action="resumed"), self.fact(extra="unexpected"))
        self.assertEqual(
            self.db.execute("select count(*) from events").fetchone()[0], 1
        )

    def test_conflict_and_reordered_delivery(self):
        self.assertEqual(
            self.queue(
                self.fact(), self.fact(action="designated", effective_on="2026-01-01")
            ),
            2,
        )
        self.assertEqual(self.queue(self.fact(action="resumed")), 1)
        for key, body in self.db.execute(
            "select id,body from events order by rowid desc"
        ):
            ts = str(int(time.time()))
            signature = (
                "sha256="
                + hmac.digest(
                    b"secret", ts.encode() + b"." + body.encode(), hashlib.sha256
                ).hex()
            )
            for expected in (True, False):
                self.assertEqual(
                    receive.receive(
                        self.inbox, "secret", ts, signature, key, body.encode()
                    ),
                    expected,
                )
        current = json.loads(
            self.inbox.execute("SELECT data FROM site_notices").fetchone()[0]
        )
        self.assertEqual(current["action"], "conflict")
        self.assertEqual(
            self.inbox.execute("SELECT count(*) FROM companies").fetchone()[0], 0
        )

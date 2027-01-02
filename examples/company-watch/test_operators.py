import json
import os
import sqlite3
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import operators
import receive
import watch

A = "9000000000000"
B = "8000000000001"
KEY = ("65", "0012345678")
OTHER = ("63", KEY[1])
D1, D2, D3 = (date.fromisoformat(d) for d in ("2025-09-30", "2026-03-31", "2026-09-30"))
SOURCE = {"source_url": "https://example.invalid/a", "source_sha256": "a" * 64}


class OperatorTests(unittest.TestCase):
    def setUp(self):
        self.db = watch.database(":memory:")
        self.addCleanup(self.db.close)
        self.days = {"65": {d: SOURCE for d in (D3, D1, D2)}}

    def events(self):
        return [
            json.loads(row[0])
            for row in self.db.execute("SELECT body FROM events ORDER BY rowid")
        ]

    def test_checkpoint(self):
        records = {(*KEY, D1): {A}, (*KEY, D2): {B}, (*KEY, D3): {A}}
        self.assertEqual(operators.sync(self.db, {KEY}, self.days, records), 0)
        with self.assertRaisesRegex(ValueError, "older"):
            operators.sync(self.db, {KEY}, {"65": {D2: SOURCE}}, records)
        with self.assertRaisesRegex(ValueError, "revised"):
            operators.sync(self.db, {KEY}, self.days, {(*KEY, D3): {B}})
        self.assertEqual(self.events(), [])
        self.assertEqual(operators.sync(self.db, {KEY}, self.days, records), 0)

    def test_missing_invalid_and_conflicts(self):
        for numbers, status in [
            (set(), "missing"),
            ({None}, "invalid"),
            ({"1000000000000"}, "invalid"),
            ({A, B}, "conflict"),
            ({A, None}, "conflict"),
        ]:
            with self.subTest(status=status):
                db = watch.database(":memory:")
                self.addCleanup(db.close)
                rec = {(*KEY, D1): {A}, (*KEY, D2): numbers, (*KEY, D3): {B}}
                self.assertEqual(operators.sync(db, {KEY}, self.days, rec, True), 2)
                events = [
                    json.loads(row[0])
                    for row in db.execute("SELECT body FROM events ORDER BY rowid")
                ]
                self.assertEqual([e["type"] for e in events], ["operator_review"] * 2)
                self.assertEqual(events[0]["after"]["status"], status)
                self.assertNotIn("legal_entity_number", events[0]["after"])

    @patch.dict(
        os.environ, WATCH_URL="https://example.invalid/site", WATCH_SECRET="test"
    )
    @patch("watch.http.client.HTTPSConnection")
    def test_delivery(self, connect):
        rec = {(*KEY, D1): {A}, (*KEY, D2): {B}, (*KEY, D3): {A}}
        self.assertEqual(operators.sync(self.db, {KEY}, self.days, rec, True), 2)
        self.assertEqual(operators.sync(self.db, {KEY}, self.days, rec, True), 0)
        first, second = self.events()
        self.assertEqual(first["type"], "operator_number_changed")
        self.assertEqual(first["after"]["observed_on"], D2.isoformat())
        self.assertEqual(second["before"], first["after"])
        client = connect.return_value
        client.getresponse.return_value.status = 503
        with self.assertRaises(RuntimeError):
            watch.deliver(self.db)
        client.getresponse.return_value.status = 200
        watch.deliver(self.db)
        inbox = sqlite3.connect(":memory:")
        self.addCleanup(inbox.close)

        def apply(call):
            _, _, body, h = call.args
            return receive.receive(
                inbox,
                "test",
                h["X-Timestamp"],
                h["X-Signature"],
                h["Idempotency-Key"],
                body,
            )

        calls = client.request.call_args_list
        self.assertEqual(
            [c.args[3]["Idempotency-Key"] for c in calls],
            [first["id"], first["id"], second["id"]],
        )
        self.assertTrue(apply(calls[2]))
        self.assertTrue(apply(calls[1]))
        self.assertFalse(apply(calls[0]))
        self.assertEqual(
            inbox.execute("SELECT observed_on FROM operator_notifications").fetchone()[
                0
            ],
            D3.isoformat(),
        )
        self.assertEqual(
            inbox.execute("SELECT count(*) FROM companies").fetchone()[0], 0
        )

    def test_file_and_duplicate_keys(self):
        import duckdb

        with tempfile.TemporaryDirectory() as root:
            keyfile = Path(root) / "sites.csv"
            keyfile.write_text(
                "service_code,establishment_number\n110,01A1234567\n110,01A1234567\n"
            )
            self.assertEqual(operators.watchlist(keyfile), {("110", "01A1234567")})
            keyfile.write_text(
                "service_code,establishment_number\n65,0012345678\n63,0012345678\n"
            )
            keys = operators.watchlist(keyfile)
            self.assertEqual(keys, {KEY, OTHER})
            path = Path(root) / "ledger.parquet"
            with duckdb.connect() as db:
                db.execute(
                    """CREATE TABLE rows_(service_code VARCHAR, establishment_number VARCHAR, observed_on DATE, legal_entity_number VARCHAR, source_url VARCHAR, source_sha256 VARCHAR)"""
                )
                db.executemany(
                    "INSERT INTO rows_ VALUES(?,?,?,?,?,?)",
                    [
                        (*k, d, n, *SOURCE.values())
                        for k, d, n in [
                            (KEY, D1, A),
                            (KEY, D1, A),
                            (KEY, D2, B),
                            (KEY, D3, B),
                            (OTHER, D1, A),
                            (OTHER, D2, A),
                            (OTHER, D3, A),
                        ]
                    ],
                )
                db.table("rows_").write_parquet(str(path))
                periods, rows = operators.snapshots(path, keys)
                self.assertEqual(operators.sync(self.db, keys, periods, rows, True), 1)
                self.assertEqual(self.events()[0]["service_code"], "65")
                db.execute("DELETE FROM rows_ WHERE observed_on=?", [D2])
                db.table("rows_").write_parquet(str(path))
                with self.assertRaisesRegex(ValueError, "Missing"):
                    operators.snapshots(path, keys)

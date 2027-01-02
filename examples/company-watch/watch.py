# /// script
# requires-python = ">=3.11"
# dependencies = ["queria==0.76.3"]
# ///
"""Compare published company snapshots locally and deliver durable notifications."""

import argparse
import hashlib
import hmac
import http.client
import json
import os
import re
import sqlite3
import subprocess
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

DATASET = "queria/houjin_bangou"
SOURCE = "houjin_bangou.legal_entities.legal_entity_numbers"
HISTORY_SOURCE = "houjin_bangou.legal_entities.legal_entity_number_changes"
COLUMNS = [
    "name",
    "kind",
    "prefecture",
    "city_and_county",
    "street_number",
    "address_outside",
    "postal_code",
    "is_closed",
    "close_date",
    "close_cause",
    "successor_legal_entity_number",
    "change_cause",
    "process",
    "correct",
    "change_date",
    "update_date",
    "name_kana",
]


def cli(*args, sql=None):
    result = subprocess.run(
        ["queria", *args, "--format", "jsonl"],
        input=sql,
        capture_output=True,
        check=False,
        text=True,
        timeout=600,
        env={
            k: v
            for k, v in os.environ.items()
            if k not in ("WATCH_URL", "WATCH_SECRET")
        },
    )
    if result.returncode:
        raise RuntimeError("Queria read failed. Check CLI access and dataset version.")
    return [json.loads(line) for line in result.stdout.splitlines()]


def snapshot(version, numbers):
    # Pass the watchlist through stdin, never command-line arguments.
    values = ",".join(f"('{n}')" for n in sorted(numbers))
    selected = ",".join(f"'{n}'" for n in sorted(numbers))
    # Compare source values, never history_seq or derived neighbour fields.
    fields = ",".join(f"{k} := {k}" for k in COLUMNS if k != "is_closed")
    rows = cli(
        "sql",
        "-",
        "--datasets",
        f"{DATASET}@{version} as h",
        sql=f"""
        WITH watch(number) AS (VALUES {values}),
        changes AS (
            SELECT legal_entity_number,
                   to_json(list(struct_pack({fields}) ORDER BY history_seq)) AS records
            FROM h.legal_entities.legal_entity_number_changes
            WHERE legal_entity_number IN ({selected})
            GROUP BY legal_entity_number
        )
        SELECT number, current_row.legal_entity_number IS NOT NULL AS present,
               {",".join(COLUMNS)}, records
        FROM watch LEFT JOIN (SELECT * FROM h.legal_entities.legal_entity_numbers
                              WHERE legal_entity_number IN ({selected})) current_row
        ON number = current_row.legal_entity_number
        LEFT JOIN changes ON number = changes.legal_entity_number
    """,
    )
    if len(rows) != len(numbers) or {r["number"] for r in rows} != numbers:
        raise ValueError("Incomplete or duplicate snapshot")
    result = {}
    for r in rows:
        row = None
        if r["present"]:
            records = r["records"] or []
            row = {k: r[k] for k in COLUMNS}
            row["_history"] = (
                json.loads(records) if isinstance(records, str) else records
            )
        result[r["number"]] = row
    return result


def database(path):
    db = sqlite3.connect(path, isolation_level="IMMEDIATE")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS baseline(number TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS cursor(version TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, body TEXT NOT NULL,
                                         attempts INTEGER DEFAULT 0, sent INTEGER);
        CREATE INDEX IF NOT EXISTS pending ON events(sent) WHERE sent IS NULL;
    """)
    return db


def difference(rows, previous):
    def key(row):
        return json.dumps(row, sort_keys=True, ensure_ascii=False)

    remaining = Counter(map(key, previous))
    result = []
    for row in rows:
        value = key(row)
        if remaining[value]:
            remaining[value] -= 1
        else:
            result.append(row)
    return result


def event(number, old, new, previous, version):
    before = (old or {}).get("_history")
    after = (new or {}).get("_history")
    old = {k: v for k, v in old.items() if k != "_history"} if old else None
    new = {k: v for k, v in new.items() if k != "_history"} if new else None
    # Older databases have only the current row. Do not announce all past
    # changes on upgrade, initial appearance or withdrawal.
    history = None
    if before is not None and after is not None:
        added = difference(after, before)
        removed = difference(before, after)
        if added or removed:
            history = {"source": HISTORY_SOURCE, "added": added, "removed": removed}
    if old == new and not history:
        return None
    key = f"{SOURCE}/{version}/{number}"
    return {
        "id": hashlib.sha256(key.encode()).hexdigest(),
        "source": SOURCE,
        "source_url": "https://www.houjin-bangou.nta.go.jp/",
        "previous_version": previous,
        "version": version,
        "detected_at": datetime.now(UTC).isoformat(),
        "legal_entity_number": number,
        "type": "missing" if new is None else "appeared" if old is None else "changed",
        "fields": [k for k in COLUMNS if (old or {}).get(k) != (new or {}).get(k)],
        "before": old,
        "after": new,
        "history": history,
    }


def validate(numbers):
    if not numbers or any(not re.fullmatch("[0-9]{13}", n) for n in numbers):
        raise ValueError("Expected one 13-digit legal entity number per line")


def subscribers(db):
    return {n for (n,) in db.execute("SELECT number FROM baseline")}


def remove(db, numbers):
    validate(numbers)
    with db:
        db.executemany("DELETE FROM baseline WHERE number=?", [(n,) for n in numbers])
        if not subscribers(db):
            db.execute("DELETE FROM cursor")


def sync(db, numbers, start=None):
    validate(numbers)
    published = cli("dataset", "versions", DATASET)
    # The public history starts with the current version, even without timestamps.
    versions = [r["id"] for r in published]
    if not versions or len(set(versions)) != len(versions):
        raise ValueError("Invalid version list")
    count = 0
    while True:
        with db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute("SELECT version FROM cursor").fetchone()
            previous = cursor[0] if cursor else None
            baseline = {
                n: json.loads(s) for n, s in db.execute("SELECT * FROM baseline")
            }
            if previous and previous not in versions:
                raise ValueError(
                    "Checkpoint unavailable. Restore the missing versions before continuing."
                )
            if previous == versions[0] and numbers == baseline.keys():
                return count
            # Only add new subscribers at the head. Replay older versions for continuing ones.
            if previous and previous != versions[0]:
                version = versions[versions.index(previous) - 1]
            else:
                version = previous or start or versions[0]
            if version not in versions:
                raise ValueError("Unknown initial version")
            active = (
                numbers
                if not previous or version == versions[0]
                else numbers.intersection(baseline)
            )
            rows = snapshot(version, active) if active else {}
            for n, row in sorted(rows.items()):
                if n in baseline and baseline[n] != row:
                    e = event(n, baseline[n], row, previous, version)
                    if e is None:
                        continue
                    db.execute(
                        "INSERT INTO events(id,body) VALUES (?,?)",
                        (e["id"], json.dumps(e, ensure_ascii=False)),
                    )
                    count += 1
            db.execute("DELETE FROM baseline")
            db.executemany(
                "INSERT INTO baseline VALUES (?,?)",
                [(n, json.dumps(row)) for n, row in rows.items()],
            )
            db.execute("DELETE FROM cursor")
            db.execute("INSERT INTO cursor VALUES (?)", (version,))
        if version == versions[0]:
            return count


def post(url, secret, eid, body):
    dest = urlsplit(url)
    if (
        dest.scheme != "https"
        or not dest.hostname
        or dest.username is not None
        or dest.fragment
    ):
        raise ValueError("Expected HTTPS webhook URL without credentials or fragment")
    stamp = str(int(time.time()))
    signature = hmac.digest(
        secret.encode(), stamp.encode() + b"." + body, "sha256"
    ).hex()
    conn = http.client.HTTPSConnection(dest.hostname, dest.port, timeout=15)
    try:
        path = (dest.path or "/") + ("?" + dest.query if dest.query else "")
        conn.request(
            "POST",
            path,
            body,
            {
                "Content-Type": "application/json",
                "Idempotency-Key": eid,
                "X-Timestamp": stamp,
                "X-Signature": "sha256=" + signature,
            },
        )
        return 200 <= conn.getresponse().status < 300
    finally:
        conn.close()


def deliver(db):
    url, secret = os.getenv("WATCH_URL"), os.getenv("WATCH_SECRET")
    if not url or not secret:
        raise ValueError("Set WATCH_URL and WATCH_SECRET")
    while True:
        with db:
            db.execute("BEGIN IMMEDIATE")
            item = db.execute(
                "SELECT id,body FROM events WHERE sent IS NULL ORDER BY rowid LIMIT 1"
            ).fetchone()
            if not item:
                return
            eid, body = item
            try:
                ok = post(url, secret, eid, body.encode())
            except (OSError, http.client.HTTPException):
                ok = False
            db.execute(
                "UPDATE events SET attempts=attempts+1,sent=? WHERE id=?",
                (int(time.time()) if ok else None, eid),
            )
        if not ok:
            raise RuntimeError(
                f"Delivery failed for {eid}. Run deliver again to retry."
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    sub = parser.add_subparsers(dest="command", required=True)
    poll = sub.add_parser("sync")
    poll.add_argument("watchlist", type=Path, nargs="?")
    sub.add_parser("list")
    for action in ("add", "remove"):
        sub.add_parser(action).add_argument("watchlist", type=Path)
    sub.add_parser("failures")
    poll.add_argument("--from-version")
    sub.add_parser("deliver")
    sub.add_parser("events").add_argument("--id")
    args = parser.parse_args()
    os.umask(0o077)
    if not args.db.is_file() and not (
        args.command in ("sync", "add") and args.watchlist
    ):
        parser.error("Database not found. Run sync first.")
    db = database(args.db)
    try:
        if args.command == "list":
            for number in sorted(subscribers(db)):
                print(number)
        elif args.command in ("sync", "add", "remove"):
            numbers = subscribers(db)
            if args.watchlist:
                incoming = set(
                    args.watchlist.read_text(encoding="utf-8-sig").splitlines()
                )
                validate(incoming)
                if args.command == "remove":
                    remove(db, incoming)
                    return
                numbers = numbers | incoming if args.command == "add" else incoming
            print(
                sync(db, numbers, getattr(args, "from_version", None)) if numbers else 0
            )
        elif args.command == "failures":
            for eid, attempts in db.execute(
                "SELECT id,attempts FROM events WHERE sent IS NULL AND attempts>0 ORDER BY rowid"
            ):
                print(json.dumps({"id": eid, "attempts": attempts}))
        elif args.command == "deliver":
            deliver(db)
        else:
            for (body,) in db.execute(
                "SELECT body FROM events WHERE ? IS NULL OR id=? ORDER BY rowid",
                (args.id, args.id),
            ):
                print(body)
    finally:
        db.close()


if __name__ == "__main__":
    main()

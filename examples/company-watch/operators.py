# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==1.5.6"]
# ///
"""Queue changes in reported establishment operators for watch.py deliver."""

import argparse
import csv
import hashlib
import json
import os
import re
from datetime import UTC, date, datetime
from pathlib import Path

import watch


SOURCES = {
    2: (
        "disability_welfare",
        "障害福祉サービス等情報公表システム",
        "https://www.wam.go.jp/content/wamnet/pcpub/top/sfkopendata/",
        "https://www.digital.go.jp/resources/open_data/public_data_license_v1.0",
    ),
    3: (
        "long_term_care",
        "厚生労働省 介護サービス情報公表システム",
        "https://www.mhlw.go.jp/stf/kaigo-kouhyou_opendata.html",
        "https://creativecommons.org/licenses/by/4.0/",
    ),
}


def watchlist(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != ["service_code", "establishment_number"]:
            raise ValueError("Expected service_code,establishment_number")
        keys = set()
        for row in reader:
            code, number = row["service_code"], row["establishment_number"]
            if (
                None in row
                or not re.fullmatch("[0-9]{2,3}", code)
                or not re.fullmatch("[0-9A-Z]{10}", number or "")
            ):
                raise ValueError(f"Invalid key on line {reader.line_num}")
            keys.add((code, number))
    if not keys or len({len(code) for code, _ in keys}) != 1:
        raise ValueError("Expected a nonempty list for a single system")
    return keys


def valid(number):
    if not re.fullmatch("[1-9][0-9]{12}", number or ""):
        return False
    total = sum(int(n) * (2 - i % 2) for i, n in enumerate(number[1:]))
    return int(number[0]) == 9 - total % 9


def state(numbers):
    if not numbers:
        return {"status": "missing"}
    if len(numbers) != 1:
        return {"status": "conflict"}
    number = next(iter(numbers))
    if not valid(number):
        return {"status": "invalid"}
    return {"status": "reported", "legal_entity_number": number}


def snapshots(path, keys):
    import duckdb

    periods, records = {}, {}
    with duckdb.connect() as con:
        # Keep the dates for the whole service, including absent watched sites.
        con.read_parquet(str(path)).create_view("ledger")
        last = con.execute("SELECT max(observed_on) FROM ledger").fetchone()[0]
        for code, day, url, digest in con.execute(
            """
            SELECT DISTINCT service_code, observed_on, source_url, source_sha256
            FROM ledger WHERE service_code IN (SELECT unnest(?))
        """,
            [sorted({k[0] for k in keys})],
        ).fetchall():
            by_date = periods.setdefault(code, {})
            if (
                day in by_date
                or not url
                or not re.fullmatch("[a-f0-9]{64}", digest or "")
                or day.strftime("%m-%d")
                not in (("03-31", "09-30") if len(code) == 2 else ("06-30", "12-31"))
            ):
                raise ValueError("Invalid snapshot date or conflicting source files")
            by_date[day] = {"source_url": url, "source_sha256": digest}
        for code, number, day, operator in con.execute(
            """
            SELECT DISTINCT service_code, establishment_number, observed_on, legal_entity_number
            FROM ledger
            WHERE (service_code, establishment_number) IN (
                SELECT unnest(?), unnest(?)
            )
        """,
            [[k[0] for k in keys], [k[1] for k in keys]],
        ).fetchall():
            records.setdefault((code, number, day), set()).add(operator)
    for code in {k[0] for k in keys}:
        days = sorted(periods.get(code, {}))
        if (
            not days
            or days[-1] != last
            or any(
                (b.year - a.year) * 12 + b.month - a.month != 6
                for a, b in zip(days, days[1:])
            )
        ):
            raise ValueError("Missing service or reporting period")
    return periods, records


def observation(day, source, numbers):
    return {"observed_on": day.isoformat(), **source, **state(numbers)}


def event(code, number, before, after):
    if state_key(before) == state_key(after):
        return None
    system, title, page, license_url = SOURCES[len(code)]
    source = f"mhlw.{system}.establishment_operators"
    key = f"{source}/{code}/{number}/{after['observed_on']}"
    changed = before["status"] == after["status"] == "reported"
    return {
        "id": hashlib.sha256(key.encode()).hexdigest(),
        "type": "operator_number_changed" if changed else "operator_review",
        "source": source,
        "source_url": page,
        "attribution": f"{title}（{page}）から抽出し Queria が加工して作成（{license_url}）",
        "detected_at": datetime.now(UTC).isoformat(),
        "service_code": code,
        "establishment_number": number,
        "before": before,
        "after": after,
    }


def state_key(row):
    return row["status"], row.get("legal_entity_number")


def sync(db, keys, periods, records, replay=False):
    db.execute(
        """CREATE TABLE IF NOT EXISTS operators(
        code TEXT, number TEXT, data TEXT NOT NULL, PRIMARY KEY(code, number))"""
    )
    with db:
        db.execute("BEGIN IMMEDIATE")
        previous = {
            (c, n): json.loads(s) for c, n, s in db.execute("SELECT * FROM operators")
        }
        if previous and len(next(iter(previous))[0]) != len(next(iter(keys))[0]):
            raise ValueError("Use a separate database per system")
        pending = []
        for code, number in sorted(keys):
            days = sorted(periods[code])
            old = previous.get((code, number))
            if old:
                checkpoint = date.fromisoformat(old["observed_on"])
                if checkpoint not in days:
                    raise ValueError("Missing checkpoint or older ledger")
                days = days[days.index(checkpoint) :]
            elif not replay:
                days = days[-1:]
            for day in days:
                new = observation(
                    day, periods[code][day], records.get((code, number, day))
                )
                if old:
                    change = event(code, number, old, new)
                    if change and new["observed_on"] == old["observed_on"]:
                        raise ValueError(
                            "Checkpoint revised. Review the source before restarting."
                        )
                    if change:
                        pending.append(change)
                old = new
            db.execute(
                "INSERT OR REPLACE INTO operators VALUES (?,?,?)",
                (code, number, json.dumps(old)),
            )
        db.executemany(
            "DELETE FROM operators WHERE code=? AND number=?", previous.keys() - keys
        )
        count = 0
        for change in sorted(pending, key=lambda e: e["after"]["observed_on"]):
            count += db.execute(
                "INSERT INTO events(id,body) VALUES (?,?) ON CONFLICT(id) DO NOTHING",
                (change["id"], json.dumps(change, ensure_ascii=False)),
            ).rowcount
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--replay", action="store_true")
    parser.add_argument("watchlist", type=Path)
    parser.add_argument("ledger", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    keys = watchlist(args.watchlist)
    periods, records = snapshots(args.ledger, keys)
    db = watch.database(args.db)
    try:
        print(sync(db, keys, periods, records, args.replay))
    finally:
        db.close()


if __name__ == "__main__":
    main()

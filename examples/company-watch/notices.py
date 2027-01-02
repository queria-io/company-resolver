"""Queue dated public notices for the same service and establishment as the watchlist."""

import argparse
import hashlib
import json
import os
import re
from datetime import UTC, date, datetime
from pathlib import Path

import operators
import watch

ACTIONS = {"designated", "closed", "suspended", "resumed"}
FIELDS = {
    "service_code",
    "establishment_number",
    "effective_on",
    "published_on",
    "action",
    "attribution",
    "source_url",
    "source_sha256",
}


def load(lines, keys, as_of):
    events = {}
    for i, line in enumerate(lines, 1):
        item = json.loads(line)
        if (
            not isinstance(item, dict)
            or set(item) != FIELDS
            or not all(isinstance(v, str) and v.strip() for v in item.values())
            or item["action"] not in ACTIONS
            or not re.fullmatch("[0-9]{2,3}", item["service_code"])
            or not re.fullmatch(
                "[0-9]{2}[0-9A-Z][0-9]{7}", item["establishment_number"]
            )
            or not re.fullmatch("[0-9a-f]{64}", item["source_sha256"])
            or not item["source_url"].startswith("https://")
        ):
            raise ValueError(f"Invalid notice on line {i}")
        effective, published = (
            date.fromisoformat(item[k]) for k in ("effective_on", "published_on")
        )
        if (
            effective.isoformat() != item["effective_on"]
            or published.isoformat() != item["published_on"]
        ):
            raise ValueError("Expected YYYY-MM-DD")
        key = item["service_code"], item["establishment_number"]
        if key not in keys or max(effective, published) > as_of:
            continue
        group = events.setdefault((*key, item["effective_on"]), {})
        group.setdefault(item["action"], {})[item["source_sha256"]] = item
    return events


def sync(db, keys, lines, as_of):
    # Append facts, including late notices. Never derive closure from absence.
    events = load(lines, keys, as_of)
    count = 0
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS notice_facts(
            code TEXT, number TEXT, day TEXT, action TEXT, data TEXT NOT NULL,
            PRIMARY KEY(code,number,day,action))""")
        for (code, number, day), by_action in sorted(
            events.items(), key=lambda x: (x[0][2], x[0])
        ):
            added = False
            for action, sources in sorted(by_action.items()):
                fact = min(
                    sources.values(),
                    key=lambda r: (r["published_on"], r["source_sha256"]),
                )
                inserted = db.execute(
                    "INSERT OR IGNORE INTO notice_facts VALUES(?,?,?,?,?)",
                    (code, number, day, action, json.dumps(fact, ensure_ascii=False)),
                ).rowcount
                added |= bool(inserted)
            if not added:
                continue
            facts = [
                json.loads(row[0])
                for row in db.execute(
                    "SELECT data FROM notice_facts WHERE code=? AND number=? AND day=? ORDER BY action",
                    (code, number, day),
                )
            ]
            actions = [r["action"] for r in facts]
            identity = "/".join(["notice", code, number, day, *actions])
            event = dict(
                id=hashlib.sha256(identity.encode()).hexdigest(),
                type="site_notice",
                service_code=code,
                establishment_number=number,
                effective_on=day,
                published_on=max(r["published_on"] for r in facts),
                action=actions[0] if len(actions) == 1 else "conflict",
                evidence=facts,
                detected_at=datetime.now(UTC).isoformat(),
            )
            count += db.execute(
                "INSERT INTO events(id,body) VALUES (?,?)",
                (event["id"], json.dumps(event, ensure_ascii=False)),
            ).rowcount
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--as-of", type=date.fromisoformat, required=True)
    parser.add_argument("watchlist", type=Path)
    parser.add_argument("notices", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    keys = operators.watchlist(args.watchlist)
    db = watch.database(args.db)
    try:
        with args.notices.open(encoding="utf8") as f:
            print(sync(db, keys, f, args.as_of))
    finally:
        db.close()


if __name__ == "__main__":
    main()

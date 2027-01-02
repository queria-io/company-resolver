"""Call receive with a dedicated SQLite connection and the raw HTTPS request."""

import hmac
import json
import time


def receive(db, secret, timestamp, signature, key, body):
    if (
        not secret
        or not timestamp
        or not timestamp.isascii()
        or not timestamp.isdecimal()
        or len(timestamp) > 12
        or abs(time.time() - int(timestamp)) > 300
    ):
        raise ValueError("Invalid timestamp or missing secret")
    expected = (
        "sha256="
        + hmac.digest(secret.encode(), timestamp.encode() + b"." + body, "sha256").hex()
    )
    if (
        not signature
        or not signature.isascii()
        or not hmac.compare_digest(signature, expected)
    ):
        raise ValueError("Invalid signature")
    event = json.loads(body)
    if not key or key != event["id"]:
        raise ValueError("Invalid event ID")
    # Apply only the first delivery. Never replace a watched number with
    # its successor or interpret a missing row as a closure.
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, body BLOB NOT NULL)"
        )
        db.execute(
            "CREATE TABLE IF NOT EXISTS companies(number TEXT PRIMARY KEY, data TEXT NOT NULL)"
        )
        if not db.execute(
            "INSERT INTO inbox VALUES (?,?) ON CONFLICT(id) DO NOTHING", (key, body)
        ).rowcount:
            return False
        if event["type"] == "site_notice":
            # An effective date is not an operator observation date. Preserve both.
            db.execute("""CREATE TABLE IF NOT EXISTS site_notices(
                code TEXT, number TEXT, effective_on TEXT, facts INTEGER, data TEXT NOT NULL,
                PRIMARY KEY(code, number))""")
            db.execute(
                """INSERT INTO site_notices VALUES (?,?,?,?,?)
                ON CONFLICT(code,number) DO UPDATE SET effective_on=excluded.effective_on,
                    facts=excluded.facts, data=excluded.data
                WHERE excluded.effective_on>site_notices.effective_on OR
                    (excluded.effective_on=site_notices.effective_on AND excluded.facts>site_notices.facts)""",
                (
                    event["service_code"],
                    event["establishment_number"],
                    event["effective_on"],
                    len(event["evidence"]),
                    json.dumps(event, ensure_ascii=False),
                ),
            )
            return True
        if event["type"] in ("operator_number_changed", "operator_review"):
            # Preserve late arrivals in inbox without reverting the latest observation.
            db.execute(
                """CREATE TABLE IF NOT EXISTS operator_notifications(
                code TEXT, number TEXT, observed_on TEXT, data TEXT NOT NULL,
                PRIMARY KEY(code, number))"""
            )
            db.execute(
                """INSERT INTO operator_notifications VALUES (?,?,?,?)
                   ON CONFLICT(code,number) DO UPDATE SET
                   data=excluded.data, observed_on=excluded.observed_on
                   WHERE excluded.observed_on > operator_notifications.observed_on""",
                (
                    event["service_code"],
                    event["establishment_number"],
                    event["after"]["observed_on"],
                    json.dumps(event["after"], ensure_ascii=False),
                ),
            )
            return True
        db.execute(
            "INSERT INTO companies VALUES (?,?) ON CONFLICT(number) DO UPDATE SET data=excluded.data",
            (
                event["legal_entity_number"],
                json.dumps(event["after"], ensure_ascii=False),
            ),
        )
        return True

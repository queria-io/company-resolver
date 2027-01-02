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
        db.execute(
            "INSERT INTO companies VALUES (?,?) ON CONFLICT(number) DO UPDATE SET data=excluded.data",
            (
                event["legal_entity_number"],
                json.dumps(event["after"], ensure_ascii=False),
            ),
        )
        return True

"""住所または法人の JSON Lines を順に照合する。Python 3.11 以降、標準ライブラリのみ。"""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

SERVICES = {
    "company": ("https://company-resolver.queria.io", "queries", 20),
    "address": ("https://geocoder.queria.io", "addresses", 25),
}


def post(url, body):
    key = os.environ.get("QUERIA_DEVELOPER_KEY")
    if not key:
        raise SystemExit("Set QUERIA_DEVELOPER_KEY")
    request = urllib.request.Request(
        url + "/v1/forward/batch",
        data=json.dumps(body, ensure_ascii=False).encode(),
        headers={"Content-Type": "application/json"},
    )
    request.add_unredirected_header("Authorization", f"Bearer {key}")
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def query(mode, row):
    if not isinstance(row, dict):
        raise TypeError("expected a JSON object")
    fields = ("name", "address", "address_kind") if mode == "company" else ("address",)
    values = {key: row[key] for key in fields if key in row}
    if fields[0] not in values or any(
        not isinstance(v, str) or not v.strip() or len(v) > 200 for v in values.values()
    ):
        raise ValueError("invalid name or address")
    if values.get("address_kind", "site") not in ("site", "headquarters"):
        raise ValueError("invalid address_kind")
    return values if mode == "company" else values["address"]


def resolve(mode, rows, db, send=post, pause=time.sleep):
    url, field, size = SERVICES[mode]
    digest = hashlib.sha256(
        json.dumps([mode, rows], sort_keys=True).encode()
    ).hexdigest()
    db.execute("CREATE TABLE IF NOT EXISTS run (digest TEXT, version TEXT)")
    db.execute(
        "CREATE TABLE IF NOT EXISTS done (line INTEGER PRIMARY KEY, answer TEXT)"
    )
    with db:
        meta = db.execute("SELECT digest, version FROM run").fetchone()
        if meta is None:
            db.execute("INSERT INTO run VALUES (?, NULL)", (digest,))
        elif meta[0] != digest:
            raise ValueError("input changed: use a new checkpoint")
    version = meta and meta[1]
    done = dict(db.execute("SELECT line, answer FROM done"))
    pending = []
    for line, row in enumerate(rows, 1):
        if line in done:
            continue
        try:
            pending.append((line, query(mode, row)))
        except (ValueError, TypeError) as error:
            print(f"line {line}: {error}", file=sys.stderr)
    for start in range(0, len(pending), size):
        if start:
            pause(6.2)
        chunk = pending[start : start + size]
        response = send(url, {field: [item for _, item in chunk]})
        answers = response["results"]
        source = response["source"]
        current = source["version"]
        if not current or (version is not None and current != version):
            raise ValueError(
                "missing or changed source version: start a new checkpoint"
            )
        if not isinstance(answers, list) or len(answers) != len(chunk):
            raise ValueError("unexpected result count")
        version = current
        with db:
            db.execute("UPDATE run SET version = ?", (version,))
            for (line, item), answer in zip(chunk, answers, strict=True):
                if (
                    not isinstance(answer, dict)
                    or not isinstance(answer.get("results"), list)
                    or "error" in answer
                    or answer.get("source", source) != source
                    or (mode == "address" and answer.get("address") != item)
                    or (
                        mode == "company"
                        and answer.get("status")
                        not in ("matched", "ambiguous", "candidates", "not_found")
                    )
                ):
                    print(f"line {line}: invalid response", file=sys.stderr)
                    continue
                done[line] = json.dumps(
                    {**answer, "source": source}, ensure_ascii=False
                )
                db.execute("INSERT INTO done VALUES (?, ?)", (line, done[line]))
    return [
        json.loads(done[i]) if i in done else {"error": "unresolved"}
        for i in range(1, len(rows) + 1)
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=SERVICES)
    parser.add_argument("input", type=Path)
    parser.add_argument("checkpoint", type=Path)
    args = parser.parse_args()
    rows = [
        json.loads(line) for line in args.input.read_text(encoding="utf-8").splitlines()
    ]
    db = sqlite3.connect(args.checkpoint)
    try:
        results = resolve(args.mode, rows, db)
    finally:
        db.close()
    for result in results:
        print(json.dumps(result, ensure_ascii=False))
    return int(any("error" in result for result in results))


if __name__ == "__main__":
    sys.exit(main())

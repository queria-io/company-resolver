"""Build immutable, local Worker assets from complete establishment operator tables."""

import argparse
import hashlib
import json
import tempfile
import re
from collections import defaultdict
from datetime import date
from pathlib import Path

import duckdb


def supplements(municipal, notices):
    buckets = defaultdict(lambda: defaultdict(list))
    credits = set()
    for kind, path in [("municipal", municipal), ("notice", notices)]:
        if not path:
            continue
        with path.open(encoding="utf8") as f:
            for line in f:
                row = json.loads(line)
                code, number = row.pop("service_code"), row.pop("establishment_number")
                required = {
                    "source_url",
                    "source_sha256",
                    "attribution",
                    "published_on",
                }
                if kind == "notice":
                    required.update(["effective_on", "action"])
                    if row["action"] not in (
                        "closed",
                        "designated",
                        "resumed",
                        "suspended",
                    ):
                        raise ValueError("invalid notice")
                    date.fromisoformat(row["effective_on"])
                else:
                    required.update(
                        [
                            "observed_on",
                            "owner_basis",
                            "corporate_name",
                            "legal_entity_number",
                            "name",
                            "address",
                            "precision",
                        ]
                    )
                    if row["owner_basis"] not in (
                        "reported_number",
                        "unique_name",
                        "same_city",
                    ):
                        raise ValueError("invalid basis")
                    date.fromisoformat(row["observed_on"])
                if (
                    set(row) != required
                    or not re.fullmatch("[0-9]{2,3}", code)
                    or not re.fullmatch("[0-9]{2}[0-9A-Z][0-9]{7}", number)
                    or not re.fullmatch("[0-9a-f]{64}", row["source_sha256"])
                    or not row["source_url"].startswith("https://")
                    or not row["attribution"]
                ):
                    raise ValueError("invalid supplement")
                date.fromisoformat(row["published_on"])
                credits.add(row["attribution"])
                buckets[int(number[-7:]) % 4096][f"{kind}:{code}/{number}"].append(row)
    return buckets, sorted(credits)


def build(paths, destination, osaka=None, municipal=None, notices=None):
    if municipal and osaka:
        raise ValueError("Use one municipal input")
    buckets, credits = supplements(municipal, notices)
    db = duckdb.connect()
    db.execute("set threads=4")
    db.execute(
        """
        create temp table ledger as
        select service_code, establishment_number, observed_on::varchar as day,
               name, address, legal_entity_number, corporate_name, source_url, source_sha256,
               cast(right(establishment_number, 7) as integer) % 4096 as bucket
        from read_parquet(?)
    """,
        [paths],
    )
    invalid = db.execute("""
        select count(*) from ledger
        where not coalesce(
            ((regexp_full_match(service_code,'[0-9]{2}') and regexp_full_match(establishment_number,'[0-9]{10}') and right(day,5) in ('03-31','09-30'))
             or (regexp_full_match(service_code,'[0-9]{3}') and regexp_full_match(establishment_number,'[0-9]{2}[0-9A-Z][0-9]{7}') and right(day,5) in ('06-30','12-31')))
            and regexp_full_match(source_sha256,'[0-9a-f]{64}') and starts_with(source_url,'https://'), false)
    """).fetchone()[0]
    if invalid:
        raise ValueError(f"invalid operator rows: {invalid}")
    dates = {}
    for code, day in db.execute(
        "select distinct service_code,day from ledger order by 1,2"
    ).fetchall():
        dates.setdefault(code, []).append(day)
    if not dates:
        raise ValueError("empty ledger")
    if osaka:
        db.execute(
            """
            insert into ledger
            select 'osaka:' || service_code, establishment_number, observed_on::varchar,
                   name, address, legal_entity_number, corporate_name, source_url, source_sha256,
                   cast(right(establishment_number,7) as integer) % 4096
            from read_json(?, format='newline_delimited', columns={
                service_code:'varchar', establishment_number:'varchar', observed_on:'varchar',
                name:'varchar',address:'varchar',legal_entity_number:'varchar',
                corporate_name:'varchar',source_url:'varchar',source_sha256:'varchar'})
        """,
            [str(osaka)],
        )
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        stage = Path(temp)
        hashes = []
        rows = db.execute("""
            select bucket, service_code || '/' || establishment_number,
                   to_json(list(struct_pack(observed_on := day, name := name, address := address,
                         legal_entity_number := legal_entity_number, corporate_name := corporate_name,
                         source_url := source_url, source_sha256 := source_sha256)
                         order by day,source_sha256,legal_entity_number,name,address,corporate_name))
            from ledger group by 1,2 order by 1,2
        """)
        row = rows.fetchone()
        for i in range(4096):
            parts = []
            while row and row[0] == i:
                parts.append(json.dumps(row[1]) + ":" + row[2])
                row = rows.fetchone()
            for key, items in sorted(buckets[i].items()):
                parts.append(
                    json.dumps(key)
                    + ":"
                    + json.dumps(items, sort_keys=True, ensure_ascii=False)
                )
            payload = ("{" + ",".join(parts) + "}").encode()
            if len(payload) > 2_000_000:
                raise ValueError(f"operator bucket {i} exceeds size limit")
            (stage / f"{i}.json").write_bytes(payload)
            hashes.append(hashlib.sha256(payload).hexdigest())
        version = hashlib.sha256(json.dumps([dates, hashes]).encode()).hexdigest()
        target = destination / version
        if not target.exists():
            stage.rename(target)
        else:
            for i, digest in enumerate(hashes):
                if (
                    hashlib.sha256((target / f"{i}.json").read_bytes()).hexdigest()
                    != digest
                ):
                    raise ValueError("existing operator bucket differs")
        manifest = destination / "manifest.tmp"
        manifest.write_text(
            json.dumps(dict(version=version, dates=dates, credits=credits))
        )
        manifest.replace(destination / "manifest.json")
        print(version)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("tables", nargs="+")
    parser.add_argument("--osaka", type=Path, help="osaka.py JSONL output")
    parser.add_argument("--municipal", type=Path)
    parser.add_argument("--notices", type=Path)
    args = parser.parse_args()
    build(args.tables, args.destination, args.osaka, args.municipal, args.notices)

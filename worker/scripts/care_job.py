"""Local scheduled care refresh. No publication or delivery."""

import argparse
import csv
import fcntl
import io
import json
import os
import subprocess
import sys
import tempfile
from collections import Counter
from datetime import datetime
from pathlib import Path
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

from care_regions import check_queria, keyed, master
from local_operators import convert
from pending_care import PENDING, check_pending
from refresh_care import PUBLISHERS, atomic, fetch, refresh, sha, write_json

SOURCE_ERRORS = (
    ValueError,
    OSError,
    subprocess.SubprocessError,
    LookupError,
    TypeError,
    AttributeError,
    csv.Error,
    BadZipFile,
    ImportError,
)
HERE = Path(__file__).resolve().parent
META = (
    "observed_on",
    "published_on",
    "precision",
    "source_url",
    "source_sha256",
    "attribution",
)
CLI = ["uvx", "--offline", "queria@0.76.3", "sql"]


def read(path):
    return json.loads(path.read_bytes()) if path.exists() else {}


def query(query, path):
    subprocess.run(
        CLI
        + [query, "--format", path.suffix[1:], "--out", str(path), "--timeout", "600"],
        check=True,
        timeout=900,
        capture_output=True,
    )


def inventory(folder, today, force):
    cache = folder / "inventory.json"
    old = read(cache)
    if (
        old
        and not force
        and (today - datetime.fromisoformat(old["as_of"]).date()).days < 7
    ):
        return old, []
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        root = Path(tmp)
        book = root / "codes.xlsx"
        book.write_bytes(fetch("https://www.soumu.go.jp/main_content/000925835.xlsx"))
        records = master(book)
        query(
            "select lg_code as local_government_code,prefecture,city,code_type from lg_code.main.mart_lg_code",
            root / "lg.jsonl",
        )
        check_queria(records, root / "lg.jsonl")
        query(
            "select local_government_code,level,status,checked,stale,rows,conformance from open_data_coverage.coverage.coverages where item='care_service'",
            root / "ods.jsonl",
        )
        ods = keyed(root / "ods.jsonl", "local_government_code")
        ids = {
            k
            for k, r in records.items()
            if r["kind"] not in {"ward", "northern_village"}
        }
        if ids != ods.keys() or not (set(PUBLISHERS) | {"271004"}) <= ids:
            raise ValueError("review national denominator")
        data = {
            "as_of": today.isoformat(),
            "source_sha256": sha(book.read_bytes()),
            "regions": {k: {**records[k], **ods[k]} for k in sorted(ids)},
        }
        changes = [
            k
            for k, row in data["regions"].items()
            if old and old["regions"].get(k) != row
        ]
        write_json(cache, data)
        return data, changes


def match(folder, inputs, today, registry, force):
    output = folder / "operators.jsonl"
    old = read(folder / "matches.json")
    key = sha(json.dumps(inputs, sort_keys=True).encode())
    if (
        not force
        and old.get("key") == key
        and output.is_file()
        and sha(output.read_bytes()) == old["sha256"]
    ):
        return old
    sources = []
    codes = {}
    for code, files in inputs.items():
        for file in files:
            with (folder / file["filename"]).open(
                newline="", encoding="utf8"
            ) as stream:
                sources.append(
                    ({k: file[k] for k in META}, list(csv.DictReader(stream)))
                )
            codes[file["source_url"]] = code
    counts = Counter()
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        if not registry:
            registry = Path(tmp) / "names.csv"
            sql = (
                (HERE / "local-names.sql")
                .read_text()
                .replace("date '2026-12-01'", f"date '{today}'")
            )
            query(sql, registry)
        scratch = Path(tmp) / "candidate.jsonl"
        with (
            registry.open(encoding="utf-8-sig", newline="") as stream,
            scratch.open("w", encoding="utf8") as out,
        ):
            for item in convert(sources, csv.DictReader(stream), today):
                counts[codes[item["source_url"]]] += 1
                print(json.dumps(item, ensure_ascii=False), file=out)
        if not inputs or set(counts) != inputs.keys():
            raise ValueError("empty operator result")
        new = {
            "key": key,
            "matched_on": today.isoformat(),
            "sha256": sha(scratch.read_bytes()),
            "rows": counts,
        }
        scratch.replace(output)
        write_json(folder / "matches.json", new)
        return new


def reviewed_kobe(folder, watch, candidates):
    # Only the reviewed pages of this issue can be joined. The verifier pins
    # the PDF digest, dates, services and establishment numbers.
    url = "https://www.city.kobe.lg.jp/documents/10369/3991gazouka.pdf"
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        pdf = Path(tmp) / "3991.pdf"
        pdf.write_bytes(fetch(url))
        result = subprocess.run(
            [
                sys.executable,
                str(watch / "kobe_reviewed.py"),
                str(pdf),
                str(candidates),
            ],
            timeout=60,
            capture_output=True,
            check=True,
        )
    rows = list(map(json.loads, result.stdout.splitlines()))
    if len(rows) != 15 or any(r["source_url"] != url for r in rows):
        raise ValueError("unexpected Kobe review output")
    filename = "kobe-" + sha(result.stdout) + ".jsonl"
    atomic(folder / filename, result.stdout)
    return {
        "published_on": max(r["published_on"] for r in rows),
        "actions": Counter(r["action"] for r in rows),
        "data_file": filename,
        "rows": len(rows),
    }


def coverage(data, states, notice, matches, errors, today, pending=None, kobe=None):
    out = io.StringIO(newline="")
    w = csv.writer(out, lineterminator="\n")
    w.writerow(
        [
            "code",
            "name",
            "kind",
            "prefecture_code",
            "ods_as_of",
            "ods_status",
            "ods_checked",
            "ods_stale",
            "ods_rows",
            "ods_conformance",
            "care_status",
            "observed_on",
            "published_on",
            "verified_on",
            "age_days",
            "normalized_rows",
            "eligible_rows",
            "candidate_rows",
            "welfare_notice_status",
            "latest_notice",
            "designated",
            "closed",
            "checked_on",
            "pending_verified_on",
            "pending_rows",
            "pending_invalid_numbers",
        ]
    )
    for code, row in sorted(data["regions"].items()):
        check = (pending or {}).get(code, {})
        counts = check.get("result", {})
        s = states.get(code, {})
        files = s.get("files", [])
        n = notice if code == "271004" else (kobe or {}) if code == "281000" else {}
        actions = n.get("actions", {})
        w.writerow(
            [
                code,
                row["name"],
                row["kind"],
                row["prefecture_code"],
                data["as_of"],
                row["status"],
                row["checked"],
                row["stale"],
                row["rows"],
                row["conformance"],
                "review"
                if code in errors
                else "date_unverified"
                if code in PENDING and not s
                else "not_monitored"
                if not s
                else "match_failed"
                if "match" in errors
                else "monitored",
                s.get("observed_on"),
                s.get("published_on"),
                s.get("verified_on"),
                (today - datetime.fromisoformat(s["observed_on"]).date()).days
                if s
                else None,
                sum(f["rows"] for f in files) if s else None,
                sum(f["eligible"] for f in files) if s else None,
                matches.get("rows", {}).get(code),
                "review"
                if (code == "271004" and "notices" in errors)
                or (code == "281000" and "kobe" in errors)
                else "reviewed_issue"
                if code == "281000" and n
                else "monitored"
                if n
                else "not_monitored",
                n.get("published_on"),
                actions.get("designated"),
                actions.get("closed"),
                today,
                check.get("verified_on"),
                counts.get("rows"),
                len(counts["invalid_number_rows"]) if counts else None,
            ]
        )
    return out.getvalue().encode("utf-8-sig")


def run(args):
    folder = args.state
    today = datetime.now(ZoneInfo("Asia/Tokyo")).date()
    states = {}
    errors = {}
    status = {}
    notices = {}
    matches = {}
    changes = []

    def failure(key, exc):
        if isinstance(exc, subprocess.CalledProcessError):
            errors[key] = f"{Path(exc.cmd[0]).name} exit {exc.returncode}"
        else:
            errors[key] = str(exc) if type(exc) is ValueError else type(exc).__name__

    for code in PUBLISHERS:
        path = folder / (code + ".json")
        try:
            previous = read(path)
            s, status[code] = refresh(code, folder, previous, today, force=args.force)
            if previous != s:
                if previous and previous["files"] != s["files"]:
                    write_json(
                        folder / (code + "-" + previous["catalog_hash"] + ".json"),
                        previous,
                    )
                write_json(path, s)
            states[code] = s
        except SOURCE_ERRORS as exc:
            failure(code, exc)
    if args.watch:
        try:
            root = folder / "notices"
            result = subprocess.run(
                [sys.executable, str(args.watch / "sync_osaka.py"), str(root)],
                capture_output=True,
                text=True,
                check=True,
                timeout=1800,
            )
            n = read(root / "summary.json")
            if (
                n["municipality_code"] != "271004"
                or sha((root / n["data_file"]).read_bytes()) != n["sha256"]
            ):
                raise ValueError("invalid notice snapshot")
            notices = {
                k: n[k] for k in ("published_on", "actions", "data_file", "rows")
            }
            status["notices"] = json.loads(result.stdout)["new_rows"]
        except SOURCE_ERRORS as exc:
            failure("notices", exc)
    try:
        matches = match(
            folder,
            {code: s["files"] for code, s in states.items()},
            today,
            args.registry,
            args.force,
        )
    except SOURCE_ERRORS as exc:
        failure("match", exc)
    kobe = {}
    if args.kobe_candidates:
        try:
            kobe = reviewed_kobe(folder, args.watch, args.kobe_candidates)
        except SOURCE_ERRORS as exc:
            failure("kobe", exc)
    pending_changes = []
    pending_errors = {}
    if args.pending:
        pending_changes, pending_errors = check_pending(
            folder, today, args.force_inventory
        )
        status["pending_changes"] = len(pending_changes)
    try:
        data, changes = inventory(folder, today, args.force_inventory)
        status["inventory_changes"] = len(changes)
        atomic(
            folder / "coverage.csv",
            coverage(
                data,
                states,
                notices,
                matches,
                errors,
                today,
                read(folder / "pending.json") if args.pending else {},
                kobe,
            ),
        )
    except SOURCE_ERRORS as exc:
        failure("coverage", exc)
    report = {
        "checked_on": today.isoformat(),
        "status": status,
        "coverage_changes": changes,
        "kobe": kobe,
        "pending_changes": pending_changes,
        "pending_errors": pending_errors,
        "errors": errors,
        "notices": notices,
        "matches": matches,
        "sources": {
            k: [f["source_sha256"] for f in s["files"]] for k, s in states.items()
        },
    }
    old = read(folder / "summary.json")
    if kobe and kobe != old.get("kobe"):
        status["kobe"] = "reviewed"
    if matches and old.get("matches", {}).get("sha256") != matches["sha256"]:
        status["candidates"] = "rebuilt"
    report["recovered"] = sorted(set(old.get("errors", {})) - errors.keys())
    write_json(folder / "summary.json", report)
    with (folder / "runs.jsonl").open("a", encoding="utf8") as stream:
        print(json.dumps(report, ensure_ascii=False), file=stream)
    if (
        errors
        or pending_errors != old.get("pending_errors", {})
        or report["recovered"]
        or not args.quiet
        or any(v not in ("unchanged", "verified", 0) for v in status.values())
    ):
        print(
            json.dumps(report, ensure_ascii=False),
            file=sys.stderr if errors else sys.stdout,
        )
    return int(bool(errors))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("state", type=Path)
    p.add_argument("--watch", type=Path, help="company-watch script directory")
    p.add_argument("--registry", type=Path, help="precomputed local-names.sql CSV")
    for flag in ("force", "force-inventory", "quiet", "pending"):
        p.add_argument("--" + flag, action="store_true")
    p.add_argument("--kobe-candidates", type=Path)
    args = p.parse_args()
    if args.kobe_candidates and not args.watch:
        p.error("--kobe-candidates requires --watch")
    os.umask(0o077)
    args.state.mkdir(parents=True, exist_ok=True)
    with (args.state / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sys.exit(run(args))

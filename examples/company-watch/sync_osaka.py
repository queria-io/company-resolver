"""Discover Osaka welfare gazette annexes and publish a complete local snapshot."""

import argparse
import fcntl
import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
from collections import Counter
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from osaka_notices import decode

ROOT = "https://www.city.osaka.lg.jp/koho/"
INDEX = ROOT + "Curr.html"
TARGET = r"指定障害福祉サービス事業(者の指定|の廃止)"
ANNEX = re.compile(
    TARGET
    + r'（PDF[^<]+</a>\s*<ul[^>]*><li><a href="'
    + re.escape(ROOT)
    + r'(cmsfiles/\d+/(\d+)/\3_1\.pdf)">別紙'
)


def download(url):
    time.sleep(0.5)
    # No redirects or arbitrary hosts. Only fixed paths and validated numeric ids.
    return subprocess.check_output(
        ["curl", "-q", "-fsS", "--max-time", "60", "--max-filesize", "5000000", url],
        timeout=65,
    )


def page(fetch, url):
    html = fetch(url).decode()
    if "大阪市公報" not in html or "</html>" not in html:
        raise ValueError(f"invalid or truncated gazette page {url}")
    return html


def issues(fetch):
    html = page(fetch, INDEX)
    names = re.findall(r'href="' + re.escape(ROOT) + r'(\d{8}r?\.html)"', html)
    if not names or len(names) != html.count("日発行分）"):
        raise ValueError("check the issue index")
    return set(names)


def discover(fetch, filename):
    html = page(fetch, ROOT + filename)
    day = date.fromisoformat(filename[:8])
    label = f"令和{day.year - 2018}年{day.month}月{day.day}日発行分"
    if label not in html:
        raise ValueError(f"unexpected issue date {filename}")
    found = ANNEX.findall(html)
    if len(found) != len(re.findall(TARGET + r"(?!の取消し)", html)):
        raise ValueError(f"missing annex link in {filename}")
    for label, path, _ in found:
        action = "closed" if label == "の廃止" else "designated"
        yield ROOT + path, (day.isoformat(), action)


def digest(content):
    return hashlib.sha256(content).hexdigest()


def atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def identity(row):
    return tuple(
        row[k]
        for k in ("service_code", "establishment_number", "effective_on", "action")
    )


def update(folder, fetch, today):
    pointer = folder / "summary.json"
    seen, docs, facts = set(), {}, {}
    if pointer.exists():
        state = json.loads(pointer.read_bytes())
        seen = set(state["issue_files"])
        docs = state["documents"]
        if not re.fullmatch(r"[a-f0-9]{64}", state["sha256"]):
            raise ValueError("invalid snapshot hash")
        data = (folder / (state["sha256"] + ".jsonl")).read_bytes()
        if digest(data) != state["sha256"] or state["checked_on"] > today:
            raise ValueError("corrupt snapshot or clock moved backwards")
        facts = {identity(row): row for row in map(json.loads, data.splitlines())}
        if (
            len(facts) != state["rows"]
            or len(docs) != state["annexes"]
            or len(seen) != state["issues"]
        ):
            raise ValueError("incomplete local snapshot")
    pages = issues(fetch)
    latest = date.fromisoformat(max(pages)[:8])
    if latest.isoformat() > today:
        raise ValueError("future issue")
    # The official page drops the previous fiscal year in April.
    fiscal_start = f"{latest.year - (latest.month < 4)}0401"
    if any(name[:8] >= fiscal_start for name in seen - pages):
        raise ValueError("previously listed issue missing")
    added = pages - seen
    before = len(facts)
    old_docs = len(docs)
    for name in sorted(added):
        for url, (published, action) in discover(fetch, name):
            if url in docs:
                raise ValueError("unexpected duplicate annex URL")
            data = fetch(url)
            if not data.startswith(b"%PDF-"):
                raise ValueError(f"expected PDF at {url}")
            sha = digest(data)
            for row in decode(data, published, action, url, sha):
                facts.setdefault(identity(row), row)
            docs[url] = sha
    if not facts:
        raise ValueError("no target annexes found, check the index and format")
    payload = "".join(
        json.dumps(facts[k], ensure_ascii=False) + "\n" for k in sorted(facts)
    ).encode()
    sha = digest(payload)
    state = {
        "municipality_code": "271004",
        "municipality_name": "大阪市",
        "source_url": INDEX,
        "checked_on": today,
        "published_on": max(r["published_on"] for r in facts.values()),
        "rows": len(facts),
        "actions": Counter(r["action"] for r in facts.values()),
        "issues": len(seen | pages),
        "annexes": len(docs),
        "issue_files": sorted(seen | pages),
        "documents": docs,
        "data_file": sha + ".jsonl",
        "sha256": sha,
    }
    # The pointer changes only after its complete immutable data file is in place.
    if len(facts) > before or not (folder / state["data_file"]).is_file():
        atomic(folder / state["data_file"], payload)
    atomic(pointer, json.dumps(state, ensure_ascii=False, sort_keys=True).encode())
    return {
        "new_issues": len(added),
        "new_annexes": len(docs) - old_docs,
        "new_rows": len(facts) - before,
        "data_file": state["data_file"],
    }


def sync(folder, fetch=download):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (folder / ".lock").open("a") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return update(
            folder, fetch, datetime.now(ZoneInfo("Asia/Tokyo")).date().isoformat()
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(json.dumps(sync(args.directory)))

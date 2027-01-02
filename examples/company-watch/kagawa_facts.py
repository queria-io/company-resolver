"""Local validation only. Fetch no text, personal details or table layout into output.

python kagawa_facts.py > kagawa.jsonl
Requires curl and poppler's pdftotext. No PDF or intermediate text saved.
"""

import hashlib
import json
import re
import subprocess
from datetime import date

# Public posting dates from the FY2025 index, not guessed from effective dates.
INDEX = (
    "https://www.pref.kagawa.lg.jp/kenko/fukushi/1002656/1002676/1002767/1002769.html"
)
BASE = "https://www.pref.kagawa.lg.jp/_res/projects/default_project/_page_/001/002/769/"
FILES = {
    "r70401kyuushi": (
        "2025-04-01",
        "7eb9287fe5e88aaf07735649782a8b9329ec226a303d6c826bb8b36dfa1051de",
    ),
    "r70601kyushi": (
        "2025-06-01",
        "d66c81e49098db100b2c3a652ae24ff1029cbb3657e7593be7ee0a5500aad4ed",
    ),
    "r70601saikai": (
        "2025-06-01",
        "7bb9659d7f98ecf6b88f0a9a3fb9e5add2f4f9a6f10fad3df2d9f392f6ca2d91",
    ),
    "r70701kyuushi": (
        "2025-07-01",
        "e86163e95608db3015fa0a465b3505bd42496fc83dec875641c1bf7acb8a228f",
    ),
    "r071001kyushi": (
        "2025-10-01",
        "bfb5faca0cbad7ee21cdf2f48b7efa4bd9a4bdc11a7dc2ca8c826201f1468ca3",
    ),
    "r71201kyushi": (
        "2025-12-01",
        "a2ea4574fc3b195d441c20ca95fda4446de183d613a5bba1692014bbfc8a496a",
    ),
    "r080201kyuushi": (
        "2026-02-01",
        "e4c5b9b35b6e3bd54038a5cbf1aa70ad7c5a726945c69b0815a5f9df8e7fc80b",
    ),
    "080301kyuushi": (
        "2026-03-01",
        "28f5212cd62783aed1b5d88c808be090aa42379c4ab04ee347230d2090010206",
    ),
}
CODES = {
    "訪問介護": "110",
    "訪問看護": "130",
    "通所介護": "150",
    "通所リハビリテーション": "160",
}


def parse(text):
    if "転載禁止" in text or "無断転載" in text or "事業所番号" not in text:
        raise ValueError("review notice")
    if ("休止について" in text) == ("再開について" in text):
        raise ValueError("ambiguous action")
    action = "suspended" if "休止について" in text else "resumed"
    numbers = re.findall(r"^\s*(37[0-9]{8})\s+", text, re.M)
    # Non-preventive service column only. Care codes do not cover preventive variants.
    services = re.findall(
        r"^[ \t]*(?:37[0-9]{8}\s+)?(訪問介護|訪問看護|通所介護|通所リハビリテーション)(?=\s|$)",
        text,
        re.M,
    )
    dates = re.findall(r"\b(R\d\d|20\d\d)/(\d{1,2})/(\d{1,2})\b", text)
    if not numbers or not len(numbers) == len(services) == len(dates):
        raise ValueError("misaligned columns")
    for num, service, (year, month, day) in zip(numbers, services, dates):
        y = int(year[1:]) + 2018 if year.startswith("R") else int(year)
        yield num, CODES[service], date(y, int(month), int(day)).isoformat(), action


def extract(fetch):
    for name, (published, digest) in FILES.items():
        source = BASE + name + ".pdf"
        data = fetch(source)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"review changed source {source}")
        text = subprocess.check_output(
            ["pdftotext", "-layout", "-", "-"], input=data
        ).decode()
        events = list(parse(text))
        expected = 2 if name in ("r70401kyuushi", "r080201kyuushi") else 1
        if len(events) != expected:
            raise ValueError("check pdftotext extraction against the pinned notice")
        for num, service, effective, action in events:
            yield dict(
                service_code=service,
                establishment_number=num,
                effective_on=effective,
                published_on=published,
                action=action,
                source_url=source,
                source_sha256=digest,
                attribution=f"香川県 令和7年度介護保険事業者指定・更新等状況一覧（{INDEX}）から事実のみ抽出",
            )


if __name__ == "__main__":
    rows = extract(
        lambda url: subprocess.check_output(["curl", "-fsSL", "--max-time", "60", url])
    )
    for row in sorted(
        rows, key=lambda r: (r["establishment_number"], r["effective_on"])
    ):
        print(json.dumps(row, ensure_ascii=False))

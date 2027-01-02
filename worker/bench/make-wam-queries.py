"""WAM NET の法人情報から EDINET と重ならない評価入力を作る。元データと出力はコミットしない。"""

import argparse
import csv
import hashlib
import io
import json
import re
import zipfile
from collections import Counter, defaultdict
from pathlib import Path


def valid(number):
    if not re.fullmatch(r"[1-9][0-9]{12}", number):
        return False
    total = sum(
        int(digit) * (1 + i % 2) for i, digit in enumerate(reversed(number[1:]))
    )
    return int(number[0]) == 9 - total % 9


def records(path):
    with zipfile.ZipFile(path) as archive:
        (filename,) = [n for n in archive.namelist() if n.lower().endswith(".csv")]
        with archive.open(filename) as stream:
            reader = csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig"))
            for row in reader:
                yield tuple(
                    row[key].strip()
                    for key in (
                        "法人番号",
                        "法人の名称",
                        "法人住所（市区町村）",
                        "法人住所（番地以降）",
                    )
                )


def prepare(files, excluded, limit):
    counts = Counter()
    companies = defaultdict(set)
    for path in files:
        for number, name, city, street in records(path):
            counts["rows"] += 1
            if not valid(number):
                counts["invalid_number_rows"] += 1
                continue
            companies[number].add((name, city, street))
    candidates = []
    for number, variants in companies.items():
        if number in excluded:
            counts["excluded_ids"] += 1
        elif len(variants) != 1:
            counts["conflicting_ids"] += 1
        else:
            ((name, city, street),) = variants
            if not name or not city:
                counts["incomplete_ids"] += 1
                continue
            candidates.append({"truth": number, "name": name, "address": city + street})
    candidates.sort(key=lambda r: hashlib.sha256(r["truth"].encode()).digest())
    counts.update(
        valid_ids=len(companies),
        eligible=len(candidates),
        selected=min(limit, len(candidates)),
    )
    return candidates[:limit], counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offset", type=int, default=0, help="抽出順の先頭から除く法人数")
    parser.add_argument("excluded", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("archives", type=Path, nargs="+")
    args = parser.parse_args()
    ids = {json.loads(line)["truth"] for line in args.excluded.read_text().splitlines()}
    if not ids or not all(re.fullmatch("[0-9]{13}", n) for n in ids):
        raise ValueError("invalid exclusion list")
    if args.offset < 0:
        parser.error("--offset must be nonnegative")
    pool, stats = prepare(args.archives, ids, args.offset + 5000)
    sample = pool[args.offset:]
    stats["offset"] = args.offset
    stats["selected"] = len(sample)
    print(json.dumps(stats))
    if len(sample) < 5000:
        raise ValueError("need at least 5000 eligible companies")
    with args.output.open("x", encoding="utf-8") as out:
        for item in sample:
            print(json.dumps(item, ensure_ascii=False), file=out)

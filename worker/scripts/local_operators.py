"""Read normalized municipal care lists and the output of local-names.sql."""

import argparse
import csv
import json
import re
from collections import defaultdict
from datetime import date
from pathlib import Path

from osaka import CODES, norm


def owner(rows, records, day):
    # name already agrees across the rows. Never use the evaluation labels.
    active = {
        r["legal_entity_number"]: norm(r["prefecture"] + r["city_and_county"])
        if r["prefecture"] and r["city_and_county"]
        else ""
        for r in records
        if r["available"] <= day and (not r["until_day"] or day < r["until_day"])
    }
    reported = {r["法人番号"] for r in rows if r["法人番号"]}
    if reported:
        if len(reported) == 1 and reported <= active.keys():
            return next(iter(reported)), "reported_number"
        return None
    if len(active) == 1:
        return next(iter(active)), "unique_name"
    if not active or not all(active.values()):
        return None
    addresses = [norm(row["所在地_連結表記"]) for row in rows]
    nearby = [
        n for n, city in active.items() if all(a.startswith(city) for a in addresses)
    ]
    if len(nearby) == 1:
        return nearby[0], "same_city"
    return None


def convert(sources, registry, through=date(2026, 12, 1)):
    groups = defaultdict(list)
    owners = {}
    for idx, (meta, sites) in enumerate(sources):
        day = date.fromisoformat(meta["observed_on"])
        published = date.fromisoformat(meta["published_on"])
        if not (date(2026, 1, 1) <= day <= published and day <= through):
            raise ValueError("Check dates against local-names.sql")
        for row in sites:
            number = row["事業所番号"]
            if not re.fullmatch(r"[0-9]{2}[0-9A-Z][0-9]{7}", number):
                continue
            for service in set(row["実施サービス"].split(";")):
                if service in CODES:
                    groups[idx, CODES[service], number].append(row)
                    owners[norm(row["法人の名称"])] = []
    for record in registry:
        key = norm(record["name"])
        if key and key in owners:
            owners[key].append(record)
    for (idx, code, number), rows in sorted(groups.items()):
        meta = sources[idx][0]
        names = {norm(row["法人の名称"]) for row in rows}
        if len(names) != 1:
            continue
        selected = owner(rows, owners[names.pop()], meta["observed_on"])
        if not selected:
            continue
        entity, basis = selected
        for row in rows:
            if row["介護サービス事業所名称"]:
                yield dict(
                    **meta,
                    service_code=code,
                    establishment_number=number,
                    name=row["介護サービス事業所名称"],
                    address=None,
                    legal_entity_number=entity,
                    owner_basis=basis,
                    corporate_name=row["法人の名称"],
                )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path)
    parser.add_argument(
        "lists", type=Path, help="JSON array with filename and source metadata"
    )
    args = parser.parse_args()
    inputs = []
    for source in json.loads(args.lists.read_text(encoding="utf8")):
        path = args.lists.parent / source.pop("filename")
        with path.open(encoding="utf-8-sig", newline="") as f:
            inputs.append((source, list(csv.DictReader(f))))
    with args.registry.open(encoding="utf-8-sig", newline="") as registry:
        for item in convert(inputs, csv.DictReader(registry)):
            print(json.dumps(item, ensure_ascii=False))

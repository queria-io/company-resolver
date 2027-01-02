"""Convert Osaka's 2026-03-01 CC BY 4.0 list and the osaka-names.sql CSV to candidate evidence."""
import argparse
import csv
import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

SOURCE = "https://data.bodik.jp/dataset/b044e63c-61c1-4c59-b004-9cc2feadf262/resource/bbc66f5d-b540-4ecc-8557-75fe935e96b0/download/270008_care_service.csv"
DIGEST = "94ec56a48c08d7649014ed4ba9228553e0430cc79580b863e70633eaaadf386c"
CODES = {
    "訪問介護（ホームヘルプ）": "110", "訪問入浴介護": "120", "訪問看護": "130",
    "訪問リハビリ": "140", "通所介護（デイサービス）": "150", "通所リハビリ": "160",
    "福祉用具貸与": "170", "短期入所生活介護（ショートステイ）": "210",
    "認知症対応型共同生活介護（グループホーム）": "320", "特定福祉用具販売": "410",
    "居宅介護支援": "430", "介護老人福祉施設（特別養護老人ホーム）": "510",
    "介護老人保健施設": "520", "介護医療院": "550", "夜間対応型訪問介護": "710",
    "認知症対応型通所介護": "720", "小規模多機能型居宅介護": "730",
    "定期巡回・随時対応型訪問介護看護": "760", "地域密着型通所介護": "780",
}


def norm(value):
    return re.sub(r"\s", "", unicodedata.normalize("NFKC", value))


def convert(sites, registry):
    groups = defaultdict(list)
    owners = {}
    for row in sites:
        number = row["事業所番号"]
        if not re.fullmatch(r"27[0-9A-Z]\d{7}", number):
            continue
        for service in row["実施サービス"].split(";"):
            if service in CODES:
                groups[CODES[service], number].append(row)
                owners[norm(row["法人の名称"])] = set()
    for record in registry:
        key = norm(record["name"])
        if key and key in owners:
            owners[key].add(record["legal_entity_number"])
    for (code, number), rows in sorted(groups.items()):
        names = {norm(row["法人の名称"]) for row in rows}
        if len(names) != 1:
            continue
        ids = owners[names.pop()]
        if len(ids) != 1:
            continue
        entity = next(iter(ids))
        if not re.fullmatch(r"[1-9][0-9]{12}", entity):
            continue
        if any(r["法人番号"] and r["法人番号"] != entity for r in rows):
            continue
        for row in rows:
            if row["介護サービス事業所名称"]:
                yield dict(service_code=code, establishment_number=number, observed_on="2026-03-01",
                           name=row["介護サービス事業所名称"], address=None, legal_entity_number=entity,
                           corporate_name=row["法人の名称"], source_url=SOURCE, source_sha256=DIGEST)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sites", type=Path)
    parser.add_argument("registry", type=Path)
    args = parser.parse_args()
    if hashlib.sha256(args.sites.read_bytes()).hexdigest() != DIGEST:
        raise ValueError("unexpected Osaka snapshot")
    with args.sites.open(encoding="utf-8-sig", newline="") as sites, args.registry.open(
        encoding="utf-8-sig", newline=""
    ) as registry:
        for item in convert(csv.DictReader(sites), csv.DictReader(registry)):
            print(json.dumps(item, ensure_ascii=False))

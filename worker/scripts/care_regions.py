"""総務省「都道府県コード及び市区町村コード」を加工し、自治体と行政区を分けます。

https://www.soumu.go.jp/denshijiti/code.html （2024-01-01更新）
https://www.soumu.go.jp/menu_kyotsuu/policy/tyosaku.html
"""

import json
import re
from collections import Counter

# 自治体標準オープンデータセットの全国1,741団体の母数に含まれない6村。
NORTHERN = {"016951", "016969", "016977", "016985", "016993", "017001"}
EXPECTED = {
    "prefecture": 47,
    "designated_city": 20,
    "city": 772,
    "town": 743,
    "village": 183,
    "special_ward": 23,
    "ward": 171,
    "northern_village": 6,
}


def check_code(code):
    if not re.fullmatch("[0-9]{6}", code):
        raise ValueError(f"Invalid code {code}")
    check = 11 - sum(int(c) * (6 - i) for i, c in enumerate(code[:5])) % 11
    if int(code[5]) != (check % 10):
        raise ValueError(f"Checksum {code}")


def master(path):
    from openpyxl import load_workbook

    book = load_workbook(path, read_only=True, data_only=True)
    try:
        general, cities = book.worksheets
        records = {}
        for sheet in (general, cities):
            parent = None
            seen = set()
            for row in sheet.iter_rows(min_row=2, values_only=True):
                raw, pref, city = row[:3]
                if raw is None and not pref and not city:
                    continue
                code = str(raw).zfill(6)
                check_code(code)
                if code in seen:
                    raise ValueError(f"Duplicate {code}")
                seen.add(code)
                if sheet is general:
                    if city is None:
                        if code[2:5] != "000":
                            raise ValueError(code)
                        parent = code
                        kind = "prefecture"
                    else:
                        kind = {
                            "市": "city",
                            "区": "special_ward",
                            "町": "town",
                            "村": "village",
                        }[city[-1]]
                        if kind == "special_ward" and code[:2] != "13":
                            raise ValueError(code)
                        if code in NORTHERN:
                            if kind != "village":
                                raise ValueError(code)
                            kind = "northern_village"
                    if not parent or records.get(parent, {}).get("name", pref) != pref:
                        raise ValueError(code)
                    prefecture = parent
                elif code in records:
                    if records[code]["kind"] != "city" or records[code]["name"] != city:
                        raise ValueError(code)
                    records[code]["kind"] = "designated_city"
                    parent = code
                    continue
                else:
                    if (
                        not parent
                        or not city.startswith(records[parent]["name"])
                        or not city.endswith("区")
                    ):
                        raise ValueError(code)
                    prefecture = records[parent]["prefecture_code"]
                    if records[prefecture]["name"] != pref:
                        raise ValueError(code)
                    kind = "ward"
                if code[:2] != prefecture[:2]:
                    raise ValueError(code)
                records[code] = {
                    "code": code,
                    "name": city or pref,
                    "kind": kind,
                    "parent_code": "" if kind == "prefecture" else parent,
                    "prefecture_code": prefecture,
                }
        counts = Counter(r["kind"] for r in records.values())
        if counts != EXPECTED:
            raise ValueError(f"Review denominator {counts}")
        return records
    finally:
        book.close()


def keyed(path, field):
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        key = row[field]
        if key in values:
            raise ValueError(f"Duplicate {key}")
        values[key] = row
    return values


def check_queria(records, path):
    codes = keyed(path, "local_government_code")
    if codes.keys() != records.keys():
        raise ValueError("Queria code list differs")
    for k, r in records.items():
        v = codes[k]
        level = r["kind"] if r["kind"] in {"ward", "prefecture"} else "municipality"
        if (v["city"] or v["prefecture"], v["prefecture"], v["code_type"]) != (
            r["name"],
            records[r["prefecture_code"]]["name"],
            level,
        ):
            raise ValueError(k)

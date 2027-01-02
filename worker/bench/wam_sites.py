"""同じ台帳行の事業所名と運営法人名を、同じ事業所住所で別々に照合する。"""

import argparse
import csv
import io
import json
import zipfile
from pathlib import Path


def sites(paths):
    for path in paths:
        with zipfile.ZipFile(path) as archive:
            (name,) = [n for n in archive.namelist() if n.lower().endswith(".csv")]
            with archive.open(name) as stream:
                yield from csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig"))


def pairs(cohort, rows):
    # 番号は標本選択と採点専用。法人名と事業所の関係は原票の同一行から取る。
    selected = {}
    for row in rows:
        number = row["法人番号"].strip()
        if number in selected or number not in cohort:
            continue
        operator = row["法人の名称"].strip()
        site = row["事業所の名称"].strip()
        city = row["事業所住所（市区町村）"].strip()
        address = city + row["事業所住所（番地以降）"].strip()
        hq = row["法人住所（市区町村）"].strip() + row["法人住所（番地以降）"].strip()
        if not site or not operator or not city or site == operator or address == hq:
            continue
        common = dict(truth=number, address=address, address_kind="site")
        selected[number] = (dict(common, name=site), dict(common, name=operator))
    return [selected[n] for n in cohort if n in selected]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cohort", type=Path)
    parser.add_argument("outdir", type=Path)
    parser.add_argument("archives", type=Path, nargs="+")
    args = parser.parse_args()
    cohort = dict.fromkeys(json.loads(line)["truth"] for line in args.cohort.read_text().splitlines())
    paired = pairs(cohort, sites(args.archives))
    if not paired:
        parser.error("no eligible sites")
    args.outdir.mkdir()
    for i, key in enumerate(("site", "operator")):
        with (args.outdir / (key + ".jsonl")).open("x", encoding="utf-8") as out:
            for pair in paired:
                print(json.dumps(pair[i], ensure_ascii=False), file=out)
    print(len(paired))

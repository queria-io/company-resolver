"""Read approved CKAN care lists into local, content-addressed CSV snapshots."""

import calendar
import csv
import hashlib
import io
import json
import os
import re
import subprocess
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

from care_lists import HEADER, SERVICES, SOURCES, convert
from osaka import CODES, norm

BODIK = "data.bodik.jp"
GIFU = "gifu-opendata.pref.gifu.lg.jp"
# One transaction per publisher. All of Sakai's services must advance together.
PUBLISHERS = {
    "270008": (
        "大阪府",
        "270008_care_service",
        "b044e63c-61c1-4c59-b004-9cc2feadf262",
        "utf-8-sig",
    ),
    "210005": ("岐阜県", "c11178-005", "b91fecd1-221c-4a6c-91d2-aee38d17564e", "cp932"),
    "271403": (
        "堺市",
        "271403_sakai_kyotakuservice",
        "932354dc-3527-4153-9a47-da7108e0b5b7",
        "utf-8-sig",
    ),
    "272035": (
        "豊中市",
        "272035_care_service",
        "bb7ab256-f9a7-4a1f-a49f-fdb511006267",
        "utf-8-sig",
    ),
    "473502": (
        "南風原町",
        "473502_care_service",
        "ee0dee5e-9f35-4964-b7d6-2b99ca9d4137",
        "cp932",
    ),
}
CC = "https://creativecommons.org/licenses/by/4.0/deed.ja"


def fetch(url):
    # Never follow a catalog URL outside the reviewed host.
    return subprocess.run(
        [
            "curl",
            "-q",
            "--fail",
            "--silent",
            "--show-error",
            "--proto",
            "=https",
            "--max-filesize",
            "50000000",
            "--connect-timeout",
            "10",
            "--max-time",
            "120",
            "--retry",
            "2",
            "--retry-max-time",
            "150",
            url,
        ],
        check=True,
        capture_output=True,
    ).stdout


def sha(data):
    return hashlib.sha256(data).hexdigest()


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            tmp.unlink()
            raise
    try:
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def write_json(path, value):
    atomic(
        path,
        (
            json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
        ).encode(),
    )


def catalog(code):
    return f"https://{GIFU if code == '210005' else BODIK}/api/3/action/package_show?id={PUBLISHERS[code][1]}"


def observed(text):
    text = norm(text)
    text = re.sub(
        r"令和(\d+)年\((\d{4})年\)",
        lambda m: m[2] + "年" if int(m[1]) + 2018 == int(m[2]) else "不一致",
        text,
    )
    found = set()
    for era, y, m, d in re.findall(r"(令和)?(\d+)年(\d+)月(\d+)日(?:時点|現在)", text):
        found.add(date(int(y) + (2018 if era else 0), int(m), int(d)))
    if len(found) != 1:
        raise ValueError("unverified observation date")
    return found.pop()


def select(code, package, today):
    name, slug, uid, _ = PUBLISHERS[code]
    gifu = code == "210005"
    host = GIFU if gifu else BODIK
    if (
        package["name"] != slug
        or package["id"] != uid
        or norm(package["organization"]["title"])
        != ("岐阜県総合企画部" if gifu else name)
    ):
        raise ValueError("publisher changed")
    license_pair = (
        ("cc-by", "http://www.opendefinition.org/licenses/cc-by")
        if gifu
        else ("cc-by-40-intl", CC)
    )
    if (package["license_id"], package["license_url"]) != license_pair:
        raise ValueError("license changed")
    groups = {}
    for r in package["resources"]:
        if r["format"].upper() != "CSV":
            continue
        label = norm(r["name"])
        title = "介護サービス事業所一覧"
        if code == "271403":
            match = re.fullmatch(r"(\d{2})(\d{2})(.+)\.csv", label)
            if not match:
                raise ValueError("unexpected Sakai filename")
            title = match[3]
            if title == "通院等乗降介助可能事業所一覧表":
                continue
            if title not in {
                norm(t[3]) for k, t in SOURCES.items() if k.startswith("sakai_")
            }:
                raise ValueError("unexpected Sakai service")
            when = date(2018 + int(match[1]), int(match[2]), 1)
        elif gifu:
            match = re.fullmatch(
                r"【全県データ】介護サービス事業所一覧\(CSV\)\((\d{4})(\d{2})\)",
                label,
                re.IGNORECASE,
            )
            if not match:
                raise ValueError("unexpected Gifu filename")
            y, m = map(int, match.groups())
            when = date(y, m, calendar.monthrange(y, m)[1])
            title = SOURCES["gifu"][3]
        else:
            when = observed(label + " " + (r.get("description") or ""))
        link = urlsplit(r["url"])
        if (
            link.scheme != "https"
            or link.netloc != host
            or link.query
            or link.fragment
            or not link.path.removeprefix("/ja").startswith(
                f"/dataset/{uid}/resource/{r['id']}/download/"
            )
            or not link.path.lower().endswith(".csv")
        ):
            raise ValueError("resource URL changed")
        published = datetime.fromisoformat(r["last_modified"] or r["created"]).date()
        groups.setdefault(title, []).append((when, published, r))
    if len(groups) != (3 if code == "271403" else 1):
        raise ValueError("incomplete resource set")
    selected = []
    for title, items in sorted(groups.items()):
        when = max(x[0] for x in items)
        latest = [x for x in items if x[0] == when]
        if len(latest) != 1:
            raise ValueError("ambiguous snapshot")
        _, published, r = latest[0]
        if not date(2026, 1, 1) <= when <= published <= today:
            raise ValueError("review publication dates")
        selected.append((title, when, published, r))
    if len({x[1] for x in selected}) > 1:
        raise ValueError("mixed reporting periods")
    return selected


def gifu_cities(notes, when):
    match = re.findall(
        rf"{when.year}年{when.month}月時点[^\n]*?更新自治体[:：]([^）)]+)", notes
    )
    if len(match) != 1:
        raise ValueError("review Gifu coverage")
    names = {x.strip().replace("関ケ原町", "関ヶ原町") for x in match[0].split("、")}
    if not all(n.endswith(("市", "町", "村")) for n in names):
        raise ValueError("invalid city")
    return names


ALIASES = {"訪問入浴": "訪問入浴介護", "介護老人保健施設（老健）": "介護老人保健施設"}


def normalize(code, raw, cities):
    reader = csv.DictReader(
        io.StringIO(raw.decode(PUBLISHERS[code][3]), newline=""), strict=True
    )
    headers = [k for k in reader.fieldnames if k]
    if len(headers) != len(set(headers)):
        raise ValueError("duplicate header")

    def rows():
        for r in reader:
            if None in r or any(r[h] is None for h in headers):
                raise ValueError("CSV width changed")
            yield r

    if code in ("210005", "271403"):
        records = convert(rows(), code == "210005", cities)
    else:
        records = ([r[k] for k in HEADER] for r in rows())
    out = io.StringIO(newline="")
    writer = csv.writer(out)
    writer.writerow(HEADER)
    count = eligible = 0
    for row in records:
        row = [v.strip() for v in row]
        if code == "272035" and row[5].startswith("豊中市"):
            row[5] = "大阪府" + row[5]
        row[2] = ";".join(
            ALIASES.get(s.strip(), SERVICES.get(s.strip(), s.strip()))
            for s in re.split("[;；]", row[2])
        )
        count += 1
        if not row[0].startswith(code[:2]):
            continue
        writer.writerow(row)
        if (
            row[1]
            and row[3]
            and re.fullmatch(code[:2] + r"[0-9A-Z][0-9]{7}", row[0])
            and any(s in CODES for s in row[2].split(";"))
        ):
            eligible += 1
    if not eligible:
        raise ValueError("no usable operator rows")
    return out.getvalue().encode(), count, eligible


def refresh(code, folder, previous, today, get=fetch, force=False):
    response = json.loads(get(catalog(code)))
    if not response["success"]:
        raise ValueError("catalog error")
    pkg = response["result"]
    selected = select(code, pkg, today)
    day = selected[0][1]
    if previous and day.isoformat() < previous["observed_on"]:
        raise ValueError("snapshot moved backwards")
    cities = gifu_cities(pkg["notes"], day) if code == "210005" else set()
    signature = sha(
        json.dumps([selected, sorted(cities)], default=str, sort_keys=True).encode()
    )
    if (
        previous
        and previous.get("catalog_hash") == signature
        and not force
        and today - date.fromisoformat(previous["verified_on"]) < timedelta(days=7)
        and all(
            (folder / f["filename"]).is_file()
            and sha((folder / f["filename"]).read_bytes()) == f["normalized_hash"]
            for f in previous["files"]
        )
    ):
        return previous, "unchanged"
    files = []
    for title, when, published, r in selected:
        raw = get(r["url"])
        if r.get("size") and len(raw) != int(r["size"]):
            raise ValueError("download size changed")
        normalized, count, eligible = normalize(code, raw, cities)
        prior = next(
            (f for f in (previous or {}).get("files", []) if f["title"] == title), None
        )
        if prior and prior["published_on"] > published.isoformat():
            raise ValueError("publication moved backwards")
        if (
            prior
            and prior["source_sha256"] != sha(raw)
            and prior["published_on"] == published.isoformat()
        ):
            raise ValueError("undated replacement needs review")
        if (
            prior
            and (not cities or sorted(cities) == previous["cities"])
            and (count < prior["rows"] * 0.7 or eligible < prior["eligible"] * 0.7)
        ):
            raise ValueError("row count fell more than 30%")
        digest = sha(normalized)
        filename = digest + ".csv"
        if (
            not (folder / filename).exists()
            or sha((folder / filename).read_bytes()) != digest
        ):
            atomic(folder / filename, normalized)
        files.append(
            {
                "title": title,
                "filename": filename,
                "normalized_hash": digest,
                "rows": count,
                "eligible": eligible,
                "observed_on": when.isoformat(),
                "published_on": published.isoformat(),
                "source_url": r["url"],
                "source_sha256": sha(raw),
                "precision": "month" if cities else "day",
                "attribution": f"このデータベースは以下の著作物を改変して利用しています。{title}、{PUBLISHERS[code][0]}、クリエイティブ・コモンズ・ライセンス 表示 4.0 国際（{CC}）",
            }
        )
    new = {
        "observed_on": day.isoformat(),
        "published_on": max(f["published_on"] for f in files),
        "cities": sorted(cities),
        "files": files,
        "catalog_hash": signature,
        "verified_on": today.isoformat(),
    }
    return new, (
        "initial"
        if not previous
        else "updated"
        if previous["files"] != files
        else "verified"
    )

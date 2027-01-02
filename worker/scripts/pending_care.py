"""Monthly check for undated care lists. Never pass these rows to matching."""

import csv
import io
import json
import re
import subprocess
from datetime import date
from urllib.parse import urlsplit

from refresh_care import BODIK, CC, fetch, sha, write_json

PENDING = {
    "072079": (
        "須賀川市",
        "072079_3488_1015940",
        "f69e1114-e03e-4a00-b0dd-474620fd8bcb",
        "utf-8-sig",
    ),
    "122041": (
        "船橋市",
        "122041_r8siteikaigo",
        "fc06e68d-5079-40a6-85be-429fac8516f0",
        "utf-8-sig",
    ),
    "272205": (
        "箕面市",
        "272205_care_service",
        "e90bb401-676e-4bab-ba3c-6628a05135e1",
        "utf-8-sig",
    ),
    "272299": ("四條畷市", "272299_8", "e7e191c8-063f-4f96-ae5c-854f1f1ab5b3", "cp932"),
    "282235": (
        "丹波市",
        "282235_kaigo_service",
        "620e644e-de38-4248-ac16-7d14acdb6b06",
        "utf-8-sig",
    ),
    "302058": (
        "御坊市",
        "302058_care_service",
        "3111849b-0fae-47d1-ad75-a8d21b2c0f5f",
        "cp932",
    ),
    "422037": (
        "島原市",
        "422037_careservice",
        "e92f163c-a49c-4999-bda8-854a57ae28e7",
        "utf-8-sig",
    ),
    "442119": (
        "宇佐市",
        "442119_care_service",
        "8304a9bd-3bdf-403d-95ed-e285c7a064cd",
        "utf-8-sig",
    ),
}


def inspect_list(code, get=fetch):
    name, slug, uid, codec = PENDING[code]
    response = json.loads(get(f"https://{BODIK}/api/3/action/package_show?id={slug}"))
    pkg = response["result"]
    if not response["success"] or (
        pkg["name"],
        pkg["id"],
        pkg["organization"]["title"],
        pkg["license_id"],
        pkg["license_url"],
    ) != (slug, uid, name, "cc-by-40-intl", CC):
        raise ValueError("review pending publisher or license")
    # Tamba publishes a newer CSV without a format label alongside a 2025 CSV.
    if code == "282235":
        (r,) = [
            r
            for r in pkg["resources"]
            if r["id"] == "b9bd2af9-ba5c-46a0-816c-b49a155bb2f9"
        ]
    else:
        (r,) = [r for r in pkg["resources"] if r["format"].upper() == "CSV"]
    link = urlsplit(r["url"])
    if (
        link.scheme != "https"
        or link.netloc != BODIK
        or link.query
        or link.fragment
        or not link.path.removeprefix("/ja").startswith(
            f"/dataset/{uid}/resource/{r['id']}/download/"
        )
        or not link.path.lower().endswith(".csv")
    ):
        raise ValueError("review pending resource")
    raw = get(r["url"])
    reader = csv.DictReader(io.StringIO(raw.decode(codec), newline=""), strict=True)
    if not reader.fieldnames or any(
        reader.fieldnames.count(k) != 1
        for k in ("事業所番号", "法人の名称", "法人番号")
    ):
        raise ValueError("review pending headers")
    count = usable = numbers = 0
    invalid = []
    for row in reader:
        count += 1
        if None in row or None in row.values():
            raise ValueError("review pending row width")
        if (
            re.fullmatch("[0-9]{2}[0-9A-Z][0-9]{7}", row["事業所番号"].strip())
            and row["法人の名称"].strip()
        ):
            usable += 1
        n = row["法人番号"].strip()
        if re.fullmatch("[0-9]{13}", n):
            numbers += 1
            if (
                int(n[0])
                != 9 - sum(int(v) * (2 - i % 2) for i, v in enumerate(n[1:])) % 9
            ):
                invalid.append(count)
    if not count:
        raise ValueError("empty pending list")
    context = [
        pkg.get("title"),
        pkg.get("notes"),
        pkg.get("extras"),
        [
            (x["name"], x.get("description"), x.get("last_modified"))
            for x in pkg["resources"]
        ],
    ]
    return {
        "rows": count,
        "usable": usable,
        "numbers": numbers,
        "invalid_number_rows": invalid,
        "source_url": r["url"],
        "source_sha256": sha(raw),
        "metadata_sha256": sha(json.dumps(context, sort_keys=True).encode()),
    }


def check_pending(folder, today, force=False, get=fetch):
    path = folder / "pending.json"
    old = json.loads(path.read_bytes()) if path.exists() else {}
    current = {}
    changes = []
    errors = {}
    for code in PENDING:
        previous = old.get(code)
        try:
            if (
                previous
                and not force
                and 0 <= (today - date.fromisoformat(previous["verified_on"])).days < 30
            ):
                current[code] = previous
                continue
            result = inspect_list(code, get)
            if not previous or result != previous["result"]:
                changes.append(code)
            current[code] = {"verified_on": str(today), "result": result}
        except (
            ValueError,
            KeyError,
            TypeError,
            OSError,
            csv.Error,
            subprocess.SubprocessError,
        ) as exc:
            errors[code] = type(exc).__name__
            if previous:
                current[code] = previous
    write_json(path, current)
    return changes, errors

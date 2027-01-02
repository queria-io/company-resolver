"""Extract 2026 April and May disability service designations/closures in Osaka.

python osaka_notices.py DIRECTORY > osaka.jsonl
Requires curl and poppler's pdftotext. DIRECTORY must be a local scratch directory.
"""

import hashlib
import json
import re
import subprocess
import sys
from datetime import date
from pathlib import Path
from unicodedata import normalize

# https://www.city.osaka.lg.jp/koho/20260430.html and /20260529.html
# Dates are gazette issue dates, not effective dates.
ANNEXES = {
    "17074": (
        "2026-04-30",
        "designated",
        "ffc147bc89bc8b0373ecdc0e5585c942a2d2b49369e2efcb1217d37d19275e98",
    ),
    "17075": (
        "2026-04-30",
        "closed",
        "8e41a69ddf0472ede3694eeffebe4f47bcc79f80c04742c73a1b5653a264f938",
    ),
    "17277": (
        "2026-05-29",
        "designated",
        "95ccadc1b681aa4e7b2e86db33d1689686947b2a1039361399033e62412a7048",
    ),
    "17278": (
        "2026-05-29",
        "closed",
        "115191f13d1c48f9e645ba4499796b4044314d15af04754ce70be42e14869091",
    ),
}
# WAM service type codes. Split joint designations, never infer a related service.
CODES = {
    "居宅介護": "11",
    "重度訪問介護": "12",
    "行動援護": "13",
    "同行援護": "15",
    "生活介護": "22",
    "短期入所": "24",
    "共同生活援助": "33",
    "自立訓練(機能訓練)": "41",
    "自立訓練(生活訓練)": "42",
    "就労選択支援": "43",
    "就労継続支援(A型)": "45",
    "就労継続支援(B型)": "46",
    "就労移行支援(一般型)": "60",
    "自立生活援助": "61",
    "就労定着支援": "62",
}


def parse(text, action):
    header = {"closed": "③廃止年月日", "designated": "③指定年月日"}[action]
    if header not in text or "⑥事業所番号" not in text:
        raise ValueError("unexpected notice type")
    fields = {}
    seen = set()
    for line in text.splitlines():
        match = re.fullmatch(r"\s*([③④⑥])\s+(.+?)\s*", line)
        if not match:
            continue
        key, value = match.groups()
        if key in fields:
            raise ValueError("repeated field")
        fields[key] = normalize("NFKC", value).strip()
        if key != "⑥":
            continue
        number = fields["⑥"]
        day = re.fullmatch(r"令和(\d+)年(\d+)月(\d+)日", fields.get("③", ""))
        if not day or not re.fullmatch(r"27[0-9]{8}", number):
            raise ValueError("bad date or establishment number")
        y, m, d = map(int, day.groups())
        effective = date(y + 2018, m, d).isoformat()
        for name in fields["④"].split("・"):
            if name not in CODES:
                raise ValueError("unknown service")
            item = (CODES[name], number, effective)
            if item in seen:
                raise ValueError("duplicate service event")
            seen.add(item)
            yield item
        fields.clear()
    if fields or not seen:
        raise ValueError("incomplete notice")


def extract(folder):
    folder.mkdir(exist_ok=True, parents=True)
    for doc, (published, action, digest) in ANNEXES.items():
        source = f"https://www.city.osaka.lg.jp/koho/cmsfiles/0000017/{doc}/{doc}_1.pdf"
        path = folder / (doc + ".pdf")
        data = (
            path.read_bytes()
            if path.exists()
            else subprocess.check_output(["curl", "-fsSL", "--max-time", "60", source])
        )
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"review changed source {source}")
        if not path.exists():
            path.write_bytes(data)
        yield from decode(data, published, action, source, digest)


def decode(data, published, action, source, digest):
    text = subprocess.check_output(
        ["pdftotext", "-layout", "-", "-"], input=data, timeout=30
    ).decode()
    doc = source.split("/")[-2]
    events = list(parse(text, action))
    if doc in ANNEXES and (
        ANNEXES[doc] != (published, action, digest)
        or len(events) != {"17074": 96, "17075": 34, "17277": 147, "17278": 40}[doc]
    ):
        raise ValueError("check extraction against the pinned annex")
    if (
        len(re.findall(r"(?m)^\s*①", text))
        != len(re.findall(r"(?m)^\s*⑥\s+[0-9]{10}\s*$", text)) + 1
    ):
        raise ValueError("check record boundaries")
    if any(
        len(field.strip().splitlines()) != 1 for field in re.findall("④ ([^⑤]+)⑤", text)
    ):
        raise ValueError("check service line wrapping")
    for service, number, day in events:
        yield {
            "service_code": service,
            "establishment_number": number,
            "effective_on": day,
            "published_on": published,
            "action": action,
            "source_url": source,
            "source_sha256": digest,
            "attribution": f"大阪市公報別紙（大阪市、{source}）を加工して作成",
        }


if __name__ == "__main__":
    for row in list(extract(Path(sys.argv[1]))):
        print(json.dumps(row, ensure_ascii=False))

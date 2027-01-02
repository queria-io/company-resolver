"""Verify the Kobe 3991 OCR candidates against manually read notices 450 and 452."""

import argparse
import hashlib
import json
from pathlib import Path

from osaka_notices import CODES

SHA256 = "c982f8a12be4e626e6e0d340bb93d52ba2eb96f0e93c72ae76d8113129dce60c"
URL = "https://www.city.kobe.lg.jp/documents/10369/3991gazouka.pdf"
# 神戸市公報第3991号（2026-12-01）の告示第450号、第452号を加工。
# Page numbers include the cover. Preserve the order and repeated numbers.
REVIEWED = {
    2: [
        ("2810201315", "居宅介護"),
        ("2810201315", "重度訪問介護"),
        ("2810602363", "行動援護"),
        ("2810802138", "重度訪問介護"),
        ("2810802344", "居宅介護"),
        ("2810802344", "重度訪問介護"),
    ],
    3: [
        ("2810502365", "生活介護"),
        ("2810602561", "生活介護"),
        ("2810602579", "就労継続支援(B型)"),
        ("2810802336", "就労継続支援(B型)"),
        ("2815102930", "就労継続支援(B型)"),
    ],
    5: [
        ("2810201216", "居宅介護"),
        ("2810201216", "重度訪問介護"),
        ("2810502332", "居宅介護"),
        ("2810502332", "重度訪問介護"),
    ],
}


def verify(content, pages):
    if hashlib.sha256(content).hexdigest() != SHA256:
        raise ValueError("Check the revised source before reuse")
    selected = [p for p in pages if p["pdf_page"] in REVIEWED]
    if [p["pdf_page"] for p in selected] != list(REVIEWED):
        raise ValueError("Missing, duplicate or reordered reviewed pages")
    output = []
    for page in selected:
        n = page["pdf_page"]
        day = "2026-10-31" if n == 5 else "2026-11-01"
        if (
            page["source_sha256"] != SHA256
            or page["source_url"] != URL
            or page["unpaired_dates"] != 0
            or [(r["number"], r["date"]) for r in page["candidates"]]
            != [(number, day) for number, _ in REVIEWED[n]]
        ):
            raise ValueError(f"Review PDF page {n}")
        for number, service in REVIEWED[n]:
            output.append(
                {
                    "service_code": CODES[service],
                    "establishment_number": number,
                    "published_on": "2026-12-01",
                    "effective_on": day,
                    "action": "closed" if n == 5 else "designated",
                    "source_sha256": SHA256,
                    "source_url": URL,
                    "attribution": f"神戸市公報第3991号（PDF {n}ページ）をQueriaが加工",
                }
            )
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("candidates", type=Path)
    args = parser.parse_args()
    for fact in verify(args.pdf.read_bytes(), json.loads(args.candidates.read_bytes())):
        print(json.dumps(fact, ensure_ascii=False))

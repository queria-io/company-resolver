"""Collect review candidates from selected PDF pages of the Kobe gazette."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
import unicodedata
from datetime import date
from pathlib import Path


def extract(cells):
    # Coordinates are relative to the top-left of a portrait page.
    numbers, dates = [], []
    for cell in sorted(cells, key=lambda c: c["y"]):
        text = re.sub(r"\s+", "", unicodedata.normalize("NFKC", cell["text"]))
        if 0.075 <= cell["x"] <= 0.135 and re.fullmatch("28[0-9]{8}", text):
            numbers.append((cell["y"], text))
        if 0.59 <= cell["x"] <= 0.74 and re.fullmatch("[令和年月日0-9]+", text):
            dates.append((cell["y"], text))
    found = []
    for i, (y, num) in enumerate(numbers):
        bound = numbers[i + 1][0] - 0.008 if i + 1 < len(numbers) else 1
        parts = [(dy, s) for dy, s in dates if y - 0.008 <= dy < min(bound, y + 0.034)]
        stamp = None
        if parts and abs(parts[0][0] - y) < 0.008:
            match = re.fullmatch(
                r"令和([0-9]{1,2})年([0-9]{1,2})月([0-9]{1,2})日",
                "".join(s for _, s in parts),
            )
            if match:
                year, month, day = map(int, match.groups())
                try:
                    value = date(2018 + year, month, day)
                    if value >= date(2019, 5, 1):
                        stamp = value.isoformat()
                except ValueError:
                    pass
        found.append({"number": num, "date": stamp, "top": round(y, 4)})
    return {
        "candidates": found,
        "unpaired_dates": sum(s.startswith("令和") for _, s in dates)
        - sum(bool(r["date"]) for r in found),
    }


def scan(pdf, pages, executable, archive=False):
    if not re.fullmatch(r"[0-9]{4}gazouka\.pdf", pdf.name):
        raise ValueError("Use the official Kobe issue filename")
    if not pages or min(pages) < 1 or len(set(pages)) != len(pages):
        raise ValueError("Provide unique, one-based PDF pages")
    section = "12108" if archive else "10369"
    source = f"https://www.city.kobe.lg.jp/documents/{section}/" + pdf.name
    before = hashlib.sha256(pdf.read_bytes()).hexdigest()
    result = []
    for page in sorted(pages):
        with tempfile.TemporaryDirectory() as tmp:
            prefix = Path(tmp) / "page"
            subprocess.run(
                [
                    "pdftoppm",
                    "-scale-to",
                    "2600",
                    "-f",
                    str(page),
                    "-l",
                    str(page),
                    "-singlefile",
                    "-png",
                    pdf.resolve(),
                    prefix,
                ],
                check=True,
                timeout=45,
            )
            cells = json.loads(
                subprocess.check_output(
                    [executable.resolve(), prefix.with_suffix(".png")], timeout=90
                )
            )
        result.append(
            {
                "pdf_page": page,
                "source_url": source,
                "source_sha256": before,
                "attribution": "神戸市公報をQueriaが加工",
                "review_required": True,
                **extract(cells),
            }
        )
    if hashlib.sha256(pdf.read_bytes()).hexdigest() != before:
        raise ValueError("PDF changed while reading")
    return result


if __name__ == "__main__":
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("pdf", type=Path)
    p.add_argument("pages", nargs="+", type=int)
    p.add_argument("--vision", type=Path, required=True)
    p.add_argument("--archive", action="store_true")
    a = p.parse_args()
    print(
        json.dumps(
            scan(a.pdf, a.pages, a.vision, a.archive), ensure_ascii=False, indent=2
        )
    )

"""Audit pinned suspension and resumption facts locally. No feeds or exports."""

import hashlib
import json
import re
import subprocess
from collections import Counter
from datetime import date
from unicodedata import normalize

import notices

TAKAMATSU = "https://www.city.takamatsu.kagawa.jp/kurashi/kurashi/nenkin/kaigohoken/service_jigyosha/kaigo202600401.files/"
NIIGATA = "https://www.city.niigata.lg.jp/iryo/shofuku/syogaiservice/shisetsuannai.files/haishi_kyushi0812.pdf"
NIIGATA_HASH = "bba295f0ad3aa5ade97a46d0663225436528fe548710bb0fc3abf6d2cbdca3a8"
TAKAMATSU_HASHES = {
    4: "a625996dc0abcc26a676ceee17cd681d8bac45f8f2781fae7d7035c8dfc813a5",
    5: "92d64502129497f87e6bd6603e72b08ac5d81c81a4a4296f47f847f4cc0c3ba2",
    6: "dca791591611b27b37437a5959778a7140dc41ab92b94e3448f223627fa715a0",
    7: "9e26476f1104d16e72149631d4ba5586a5633386dee983e0aa5b629973cbc9e3",
    8: "907a518bb8ae26e8fcf184b82ed7972020e4d96673626a06e40d30996fa6b77e",
    9: "495ad270698cc771a6723f847bb3eb38f710de2b867002a93e3bfc010cdd5d44",
    10: "aad7ca88761e72f5044c380c268f461b250a8b827eb1d07d1ad35d6b0d534c00",
    11: "cb0dd296bed6511c6a000eb7dadf2e4e8005ce9e7694578afb772f2b0de83869",
    12: "a77dcb5b459c33c99f12202315ffb48f316ba8700a73ab00a99607f73a506d35",
}
# Hash of sorted reference facts transcribed separately from the notices.
REFERENCE = "93dfbb9329d603f53ad7045a86868db9a52883c8acc0c4198d1bfb3e62f55d7f"
CODES = {
    "訪問介護": "110",
    "訪問看護": "130",
    "居宅介護支援": "430",
    "小規模多機能型居宅介護": "730",
    "定期巡回・随時対応型訪問介護看護": "760",
    "複合型サービス(看護小規模多機能型居宅介護)": "770",
    "地域密着型通所介護": "780",
}
SERVICE = re.compile(
    r"^[ \t]*(?:37[0-9]{8}[ \t]+)?(" + "|".join(map(re.escape, CODES)) + r")(?=\s|$)",
    re.MULTILINE,
)


def takamatsu(text):
    # Headers are repeated even when a category has no entries.
    sections = re.split(r"【事業所の(.+?)の届出があった事業所】", text)
    if sections[1::2] != ["再開", "所在地又は名称の変更", "休止", "失効"]:
        raise ValueError("check headings")
    for action, body in (("resumed", sections[2]), ("suspended", sections[6])):
        numbers = re.findall(r"^[ \t]*(37[0-9]{8})\b", body, re.MULTILINE)
        services = SERVICE.findall(body)
        dates = re.findall(r"\bR(0?8)/(\d{2})/(\d{2})\b", body)
        if len(numbers) != len(services) or len(numbers) != len(dates):
            raise ValueError("unpaired columns")
        for num, service, (_, m, d) in zip(numbers, services, dates, strict=True):
            yield num, CODES[service], action, date(2026, int(m), int(d)).isoformat()


def niigata(text):
    if "廃止・休止・再開事業所情報" not in text:
        raise ValueError("check title")
    matches = re.findall(
        r"放課後等デイサービス[ \t]+再開[ \t]+令和8年(\d+)月(\d+)日[^\n]*?\b(155[0-9]{7})\b",
        text,
    )
    if len(matches) != 1:
        raise ValueError("check resumption row")
    m, d, num = matches[0]
    yield num, "63", "resumed", date(2026, int(m), int(d)).isoformat()


def download(url, digest):
    data = subprocess.check_output(
        ["curl", "-q", "-fsS", "--max-time", "60", "--max-filesize", "1000000", url]
    )
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("review changed PDF")
    text = subprocess.check_output(
        ["pdftotext", "-layout", "-", "-"], input=data, timeout=20
    )
    return normalize("NFKC", text.decode())


def audit():
    sources = [("新潟市", 12, NIIGATA, NIIGATA_HASH, niigata)]
    for month, digest in TAKAMATSU_HASHES.items():
        if month == 10:  # One shared date for two rows. Do not assign it by position.
            continue
        sources.append(
            (
                "高松市",
                month,
                TAKAMATSU + f"R8.{month}.1_kyuushi.pdf",
                digest,
                takamatsu,
            )
        )
    rows = []
    facts = []
    for city, month, url, digest, parse in sources:
        published = date(2026, month, 1).isoformat()
        for num, code, action, effective in parse(download(url, digest)):
            facts.append(f"{num}|{code}|{action}|{effective}|{published}\n")
            rows.append(
                {
                    "service_code": code,
                    "establishment_number": num,
                    "action": action,
                    "effective_on": effective,
                    "published_on": published,
                    "source_url": url,
                    "source_sha256": digest,
                    "attribution": city + "の公表情報から検証用に事実のみ抽出",
                }
            )
    if hashlib.sha256("".join(sorted(facts)).encode()).hexdigest() != REFERENCE:
        raise ValueError("reference facts differ")
    keys = {(r["service_code"], r["establishment_number"]) for r in rows}
    loaded = notices.load(map(json.dumps, rows), keys, date(2026, 12, 1))
    if len(loaded) != len(rows):
        raise ValueError("unexpected notice count")
    return Counter(r["action"] for r in rows)


if __name__ == "__main__":
    print(json.dumps(audit()))

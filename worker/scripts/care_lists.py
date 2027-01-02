"""Convert pinned CC BY 4.0 municipal care lists to the same keys as Osaka's list."""

import argparse
import csv
import hashlib
import json
import subprocess
from pathlib import Path
from osaka import SOURCE, DIGEST

GIFU = "https://gifu-opendata.pref.gifu.lg.jp/dataset/b91fecd1-221c-4a6c-91d2-aee38d17564e/resource/b309ad41-b1db-4294-8a9d-746b20d3a399/download/care_service_all_202603.csv"
SAKAI = "https://data.bodik.jp/dataset/932354dc-3527-4153-9a47-da7108e0b5b7/resource/"
SOURCES = {
    "gifu": (
        "gifu.csv",
        GIFU,
        "293dfa4a7615139cc39c5122aae2039b4029742147316fbdfd6da1708feb0282",
        "【全県データ】介護サービス事業所一覧",
    ),
    "sakai_home": (
        "50-0.csv",
        SAKAI + "9c956403-0376-4b43-988a-5ccc175032b8/download/0812.csv",
        "4f667ee659e3283358590b60796606b07b73e33d7347d50a0b97bf2d049c2cd2",
        "居宅サービス等事業所一覧表",
    ),
    "sakai_area": (
        "50-1.csv",
        SAKAI + "2d23de0b-3de3-4324-a002-50d320552181/download/0812.csv",
        "8bd41d0df46957a787c13bbaf0240ec2b0b28fbc7925ef106127f76a471bbda8",
        "地域密着型施設等一覧表",
    ),
    "sakai_facility": (
        "50-2.csv",
        SAKAI + "fe404343-6605-4b5e-89bc-77a7651c0177/download/0812.csv",
        "b086c28f2c908bf3105c1d106180250314faf6ed345bd846ab91e5b863b98770",
        "施設一覧表（特別養護老人ホーム等）",
    ),
}
# 2026年3月に更新された22市町だけを対象とする。関ケ原町の原票は関ヶ原町。
UPDATED = set(
    "岐阜市 大垣市 高山市 多治見市 関市 美濃市 瑞浪市 羽島市 恵那市 美濃加茂市 各務原市 山県市 瑞穂市 下呂市 海津市 笠松町 関ヶ原町 安八町 揖斐川町 川辺町 八百津町 御嵩町".split()
)
SERVICES = {
    "訪問介護": "訪問介護（ホームヘルプ）",
    "訪問リハビリテーション": "訪問リハビリ",
    "通所リハビリテーション": "通所リハビリ",
    "通所介護": "通所介護（デイサービス）",
    "短期入所生活介護": "短期入所生活介護（ショートステイ）",
    "認知症対応型共同生活介護": "認知症対応型共同生活介護（グループホーム）",
    "介護老人福祉施設": "介護老人福祉施設（特別養護老人ホーム）",
    "介護福祉施設サービス": "介護老人福祉施設（特別養護老人ホーム）",
    "介護福祉施設サービス（ユニット型）": "介護老人福祉施設（特別養護老人ホーム）",
    "介護保健施設サービス": "介護老人保健施設",
    "介護保健施設サービス（ユニット型）": "介護老人保健施設",
    "介護医療院サービス": "介護医療院",
}
HEADER = [
    "事業所番号",
    "介護サービス事業所名称",
    "実施サービス",
    "法人の名称",
    "法人番号",
    "所在地_連結表記",
]


def convert(rows, gifu, updated=UPDATED):
    for row in rows:
        if gifu:
            city = row["市町村名"]
            if city not in updated:
                continue
            name, owner, service = (
                row["介護サービス事業所名称"],
                row["法人の名称"],
                row["実施サービス"],
            )
            address = row["住所"].strip()
            if address.startswith(city):
                address = "岐阜県" + address
            elif not address.startswith("岐阜県"):
                address = ""
        else:
            name, owner, service = row["事業所名"], row["法人名"], row["サービス種別名"]
            city = row["事業所所在地（区）"].strip()
            tail = row["事業所所在地（町番地）"].strip()
            address = "大阪府" + city + tail if city.startswith("堺市") and tail else ""
        yield [
            row["事業所番号"],
            name,
            SERVICES.get(service, service),
            owner,
            row.get("法人番号", ""),
            address,
        ]


def normalize(folder):
    if hashlib.sha256((folder / "osaka.csv").read_bytes()).hexdigest() != DIGEST:
        raise ValueError("unexpected Osaka snapshot")
    metadata = [
        dict(
            filename="osaka.csv",
            observed_on="2026-03-01",
            published_on="2026-03-30",
            precision="day",
            source_url=SOURCE,
            source_sha256=DIGEST,
            attribution="大阪府 介護サービス事業所一覧（https://data.bodik.jp/dataset/270008_care_service）を Queria が加工して作成（https://creativecommons.org/licenses/by/4.0/）",
        )
    ]
    for key, (filename, url, digest, title) in SOURCES.items():
        path = folder / filename
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"unexpected snapshot: {key}")
        gifu = key == "gifu"
        publisher = "岐阜県" if gifu else "堺市"
        output = folder / (key + ".normalized.csv")
        with (
            path.open(encoding="cp932" if gifu else "utf-8-sig", newline="") as src,
            output.open("w", encoding="utf-8", newline="") as dest,
        ):
            writer = csv.writer(dest)
            writer.writerow(HEADER)
            writer.writerows(convert(csv.DictReader(src), gifu))
        metadata.append(
            dict(
                source_url=url,
                source_sha256=digest,
                observed_on="2026-03-31" if gifu else "2026-12-01",
                precision="month" if gifu else "day",
                published_on="2026-03-31" if gifu else "2026-12-08",
                attribution=f"このデータベースは以下の著作物を改変して利用しています。{title}、{publisher}、クリエイティブ・コモンズ・ライセンス 表示 4.0 国際（https://creativecommons.org/licenses/by/4.0/deed.ja）",
                filename=output.name,
            )
        )
    (folder / "metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    if args.download:
        args.folder.mkdir(parents=True, exist_ok=True)
        for filename, url, digest, _ in [
            ("osaka.csv", SOURCE, DIGEST, ""),
            *SOURCES.values(),
        ]:
            path = args.folder / filename
            if path.exists():
                continue
            raw = subprocess.check_output(["curl", "-fsSL", "--max-time", "180", url])
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError(f"Check updated file: {filename}")
            with path.open("xb") as out:
                out.write(raw)
    normalize(args.folder)

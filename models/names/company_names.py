"""法人ごとの商号とフリガナを NFKC で正規化し、本店所在地の町字の番号 (town) を作る。
DuckDB に NFKC の関数が無いので、ここだけ Python で書く。town は worker/src/normalize.ts の townOf と同じ規則にする"""
import re
import unicodedata

import pyarrow as pa
import pyarrow.compute as pc

# 町字の終わり: 最初の数字か、漢数字の丁目
TOWN_END = re.compile(r"[0-9]|[一二三四五六七八九十ニ]+丁目")
SMALL_KANA = str.maketrans("ァィゥェォッャュョヮヵヶ", "アイウエオツヤユヨワカケ")
# town の値の数。素数にする (worker/src/normalize.ts の TOWN_KEYS と同じ値)
TOWN_KEYS = 65521


def town_of(street: str | None) -> int | None:
    """丁目番地等の先頭の町字 (大字・字を除き、仮名を大きい片仮名に揃える) の番号。町字が無ければ None"""
    s = re.sub(r"\s", "", unicodedata.normalize("NFKC", street or ""))
    m = TOWN_END.search(s)
    s = s[: m.start()] if m else s
    s = re.sub(r"大字|字", "", s)
    s = "".join(chr(ord(c) + 0x60) if "ぁ" <= c <= "ゖ" else c for c in s).translate(SMALL_KANA)
    h = 0
    for c in s:
        h = (h * 131 + ord(c)) % TOWN_KEYS
    return h if s else None


def model(dbt, session):
    t = session.sql("""
        SELECT corporate_number AS legal_entity_number, name, prefecture_name AS prefecture, city_name AS city_and_county,
            lg_code AS local_government_code, nullif(furigana, '') AS furigana,
            street_number
        FROM houjin_bangou.main.mart_houjin_bangou
    """).to_arrow_table()
    for col in ("name", "furigana"):
        t = t.set_column(t.schema.get_field_index(col), col, pc.utf8_normalize(t[col], "NFKC"))
    return t.append_column("town", pa.array([town_of(s) for s in t["street_number"].to_pylist()], pa.int32()))

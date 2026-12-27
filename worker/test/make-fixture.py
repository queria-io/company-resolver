"""テスト用の小さな索引を test/fixture/ に作る。

usage (リポジトリの直下で): uv run python worker/test/make-fixture.py

本番と同じ dbt のモデルを、法人番号と適格請求書発行事業者のデータセットの代わりに手元のカタログ (下の架空の法人) に向けて流す。
- 証券コード: Parquet と、そのファイルの一覧 test/fixture/manifest.json (Worker は目録から読む。src/source.ts)
- 正引きと逆引き: 静的アセットに置くファイル test/fixture/assets/ (本番と同じく scripts/build-data.mjs が分けて置く)
法人は架空のもの。並びと規則を試すために、同じ商号を別の市区町村に置いている
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[2]

FIXTURE = Path(__file__).resolve().parent / "fixture"

COMPANIES = [
    ("1000000000001", "株式会社クエリア", "東京都", "千代田区", "131016"),
    ("1000000000002", "株式会社クエリア", "東京都", "府中市", "132063"),
    ("1000000000003", "株式会社クエリア", "広島県", "府中市", "342084"),
    ("1000000000004", "クエリア商事株式会社", "東京都", "千代田区", "131016"),
    ("1000000000005", "有限会社クエリア", "北海道", "札幌市中央区", "011011"),
    ("1000000000006", "株式会社キヤリアバンク", "東京都", "中央区", "131024"),
    ("1000000000007", "株式会社テスト工業", "東京都", "中央区", "131024"),
    ("1000000000008", "テスト工業株式会社", "大阪府", "大阪市北区", "271276"),
    # 国の機関と地方公共団体 (先頭の持ち主を候補の先頭に並べる規則 prefix_owner を試す)
    ("1000000000101", "国土交通省", "東京都", "千代田区", "131016"),
    ("1000000000201", "茨城県", "茨城県", "水戸市", "082015"),
    ("1000000000202", "府中市", "東京都", "府中市", "132063"),
    ("1000000000203", "府中市", "広島県", "府中市", "342084"),
    ("1000000000204", "千代田区", "東京都", "千代田区", "131016"),
    # 先頭が地方公共団体の名前の会社 (部局の名前をこの会社に寄せない)
    ("1000000000011", "株式会社茨城県土浦花き市場", "茨城県", "土浦市", "082031"),
    # 前に法人の種類が付いた、先頭が地方公共団体の名前の法人と、部局の名前の後ろに続く名前の法人
    ("1000000000012", "公立大学法人茨城県立大学", "茨城県", "水戸市", "082015"),
    ("1000000000013", "茨城県土浦土木事務所職員会", "茨城県", "土浦市", "082031"),
    # 先頭が地方公共団体の名前の会社 (その支店の名前はこの会社を先頭に並べ、1 文字違いの誤字は寄せない)
    ("1000000000014", "茨城県交通株式会社", "茨城県", "水戸市", "082015"),
    ("1000000000015", "府中市場運輸株式会社", "東京都", "府中市", "132063"),
    # 先頭が別の会社の商号と一致する会社 (子会社)
    ("1000000000016", "茨城県交通サービス株式会社", "茨城県", "水戸市", "082015"),
    # 同じ区で、商号が 1 文字違いで町字が違う会社 (住所の町字で並べる規則 town_match を試す)
    ("1000000000017", "株式会社サンプル", "東京都", "中央区", "131024"),
    ("1000000000018", "株式会社サンプル堂", "東京都", "中央区", "131024"),
    # 先頭が地方公共団体の名前の法人 (誤字があっても地方公共団体に寄せない)
    ("1000000000022", "茨城県土浦農業協同組合", "茨城県", "土浦市", "082031"),
    # 同じ都道府県の別の市区町村にある、商号が同じ会社 (支店の住所で別の会社に決めない規則 town_match を試す)
    ("1000000000023", "株式会社見本運輸", "東京都", "中央区", "131024"),
    ("1000000000024", "株式会社見本運輸", "東京都", "府中市", "132063"),
    # 商号が同じ会社が、別の都道府県にだけある会社
    ("1000000000025", "株式会社見本商会", "東京都", "中央区", "131024"),
    ("1000000000026", "株式会社見本商会", "広島県", "府中市", "342084"),
]
# 丁目番地等。書いていない法人は 1-1 (町字が無い)
STREETS = {"1000000000017": "日本橋一丁目2番3号", "1000000000018": "銀座２丁目４－５",
           "1000000000023": "日本橋一丁目2番3号", "1000000000025": "日本橋一丁目2番3号"}
# フリガナ。書いていない法人は NULL
FURIGANA = {"1000000000001": "クエリア", "1000000000004": "クエリアショウジ", "1000000000007": "テストコウギョウ"}
# 法人種別。書いていない法人は 301 (株式会社)
KINDS = {"1000000000101": "101", "1000000000201": "201", "1000000000202": "201", "1000000000203": "201",
         "1000000000204": "201"}
FIRST = date(2015, 10, 5)
# 閉鎖した法人 (法人番号, 商号, 都道府県, 市区町村, 丁目番地等, 市区町村コード, 閉鎖日, 承継先)
CLOSED = [
    ("1000000000009", "旧クエリア株式会社", "東京都", "千代田区", "1-1", "131016", date(2023, 1, 1), "1000000000001"),
    # 現存する法人 (1000000000017) と商号も区も同じで、町字が違う
    ("1000000000019", "株式会社サンプル", "東京都", "中央区", "新富１丁目１－１", "131024", date(2024, 6, 1), None),
    # 現存する法人 (1000000000002) と商号も市も同じで、町字が無い
    ("1000000000020", "株式会社クエリア", "東京都", "府中市", "1-1", "132063", date(2024, 6, 1), None),
    # 法人格と市区町村コードが無い
    ("1000000000021", "旧サンプル協会", None, None, None, None, date(2024, 6, 1), None),
]
# 商号を変えた法人。最初の行は旧商号 (旧商号での正引き former_name を試す)
RENAMED = {"1000000000007": "株式会社旧テスト工業", "1000000000016": "茨城県交通サービス有限会社"}
# 誤って登録した商号を訂正の行 (correct = '1') で直した法人。最初の行は誤った商号 (旧商号にしない)
CORRECTED = {"1000000000004": "クエリヤ商事株式会社"}
# 履歴。1000000000001 は所在地を 2 回変えた法人、1000000000009 は商号を変えたあと合併で閉鎖した法人、
# RENAMED は商号を 1 回変えた法人 (変更の行に前の商号を記録する)
HISTORY = [
    (c[0], 1, c[0] != "1000000000001" and c[0] not in RENAMED | CORRECTED, FIRST,
     RENAMED.get(c[0], CORRECTED.get(c[0], c[1])), None, c[2], c[3], c[4], None, None, None)
    for c in COMPANIES
] + [
    (c[0], 2, True, date(2024, 4, 1), c[1], RENAMED[c[0]], c[2], c[3], c[4], None, None, None)
    for c in COMPANIES if c[0] in RENAMED
] + [
    (c[0], 2, True, date(2016, 1, 4), c[1], None, c[2], c[3], c[4], None, None, None)
    for c in COMPANIES if c[0] in CORRECTED
] + [
    ("1000000000001", 2, False, date(2020, 4, 1), "株式会社クエリア", None, "東京都", "中央区", "131024", None, None, None),
    ("1000000000001", 3, True, date(2022, 4, 1), "株式会社クエリア", None, "東京都", "千代田区", "131016", None, None, None),
    ("1000000000009", 1, False, FIRST, "クエリア工業株式会社", None, "東京都", "千代田区", "131016", None, None, None),
    ("1000000000009", 2, True, date(2023, 1, 1), "旧クエリア株式会社", "クエリア工業株式会社", "東京都", "千代田区", "131016",
     date(2023, 1, 1), "11", "1000000000001"),
]


def source(path: Path) -> None:
    """法人番号のデータセットと同じ名前・列のテーブルを、手元の DuckLake に作る"""
    con = duckdb.connect()
    con.execute(f"ATTACH 'ducklake:{path}/catalog.sqlite' AS h (DATA_PATH '{path}/data/', DATA_INLINING_ROW_LIMIT 0)")
    con.execute("CREATE SCHEMA h.legal_entities")
    con.execute("""
        CREATE TABLE h.legal_entities.legal_entity_numbers (legal_entity_number VARCHAR, name VARCHAR, name_kana VARCHAR, kind VARCHAR,
            prefecture VARCHAR, city_and_county VARCHAR, street_number VARCHAR, local_government_code VARCHAR, assignment_date DATE,
            is_closed BOOLEAN, close_date DATE, successor_legal_entity_number VARCHAR)
    """)
    con.executemany("INSERT INTO h.legal_entities.legal_entity_numbers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, false, NULL, NULL)",
                    [(c[0], c[1], FURIGANA.get(c[0]), KINDS.get(c[0], "301"), c[2], c[3], STREETS.get(c[0], "1-1"),
                      c[4], FIRST) for c in COMPANIES])
    con.executemany("INSERT INTO h.legal_entities.legal_entity_numbers VALUES (?, ?, NULL, '301', ?, ?, ?, ?, ?, true, ?, ?)",
                    [(*c[:5], c[5], FIRST, *c[6:]) for c in CLOSED])
    con.execute("""
        CREATE TABLE h.legal_entities.legal_entity_number_changes (legal_entity_number VARCHAR, history_seq BIGINT, is_latest BOOLEAN,
            change_date DATE, name VARCHAR, previous_name VARCHAR, name_kana VARCHAR, kind VARCHAR, prefecture VARCHAR, city_and_county VARCHAR,
            street_number VARCHAR, local_government_code VARCHAR, assignment_date DATE, close_date DATE, close_cause VARCHAR,
            successor_legal_entity_number VARCHAR)
    """)
    con.executemany("""
        INSERT INTO h.legal_entities.legal_entity_number_changes
        VALUES (?, ?, ?, ?, ?, ?, NULL, '301', ?, ?, CASE WHEN ? = '131024' THEN '2-2' ELSE '1-1' END, ?, ?, ?, ?, ?)
    """, [(*r[:8], r[8], r[8], FIRST, *r[9:]) for r in HISTORY])
    # 手続の区分 (01 新規・11 商号の変更・12 所在地の変更) と訂正の区分
    # 郵便番号。千代田区の法人だけ持たせ、ほかは NULL (郵便番号の無い法人を試す)
    con.execute("ALTER TABLE h.legal_entities.legal_entity_number_changes ADD COLUMN postal_code VARCHAR")
    con.execute("UPDATE h.legal_entities.legal_entity_number_changes SET postal_code = '1000001' WHERE local_government_code = '131016'")
    con.execute("ALTER TABLE h.legal_entities.legal_entity_number_changes ADD COLUMN process VARCHAR")
    con.execute("ALTER TABLE h.legal_entities.legal_entity_number_changes ADD COLUMN correct VARCHAR")
    con.execute("""
        UPDATE h.legal_entities.legal_entity_number_changes SET
            process = CASE WHEN history_seq = 1 THEN '01' WHEN previous_name IS NOT NULL THEN '11'
                WHEN legal_entity_number IN ? THEN '11' ELSE '12' END,
            correct = CASE WHEN history_seq > 1 AND legal_entity_number IN ? THEN '1' ELSE '0' END
    """, [list(CORRECTED), list(CORRECTED)])

# 適格請求書発行事業者の登録 (法人番号, 登録年月日, 失効年月日, 取消年月日)。配布ファイルの作成日は INVOICE_AS_OF
INVOICE_AS_OF = date(2026, 11, 1)
INVOICES = [
    ("1000000000001", date(2023, 10, 1), None, None),
    ("1000000000004", date(2023, 10, 1), date(2025, 3, 31), None),
    ("1000000000009", date(2023, 10, 1), None, date(2024, 6, 30)),
]


def invoice_source(path: Path) -> None:
    """適格請求書発行事業者のデータセットと同じ名前・列のテーブルを、手元の DuckLake に作る"""
    con = duckdb.connect()
    con.execute(f"ATTACH 'ducklake:{path}/catalog.sqlite' AS i (DATA_PATH '{path}/data/', DATA_INLINING_ROW_LIMIT 0)")
    con.execute("CREATE SCHEMA i.invoices")
    con.execute("""
        CREATE TABLE i.invoices.issuers (registration_number VARCHAR, legal_entity_number VARCHAR, registration_date DATE,
            disposal_date DATE, expire_date DATE, file_date DATE)
    """)
    con.executemany("INSERT INTO i.invoices.issuers VALUES (?, ?, ?, ?, ?, ?)",
                    [(f"T{n}", n, reg, disposal, expire, INVOICE_AS_OF) for n, reg, expire, disposal in INVOICES])
    # 人格のない社団等は法人番号を持たない
    con.execute("INSERT INTO i.invoices.issuers VALUES ('T9000000000001', NULL, DATE '2023-10-01', NULL, NULL, ?)",
                [INVOICE_AS_OF])


# EDINET の提出者 (法人番号, 資本金)。候補の検索で、提出者を前に資本金の大きい順に並べるのを試す。
# 同じ接頭辞に提出者を 2 社ずつ置き (クエリア商事と有限会社クエリア、茨城県交通サービスと茨城県交通)、資本金の向きも試す
EDINET_FILERS = [("1000000000004", 100), ("1000000000005", 50), ("1000000000016", 500), ("1000000000014", 50)]


def edinet_source(path: Path) -> None:
    """EDINET のデータセットと同じ名前・列のテーブルを、手元の DuckLake に作る"""
    con = duckdb.connect()
    con.execute(f"ATTACH 'ducklake:{path}/catalog.sqlite' AS e (DATA_PATH '{path}/data/', DATA_INLINING_ROW_LIMIT 0)")
    con.execute("CREATE SCHEMA e.filings")
    con.execute("""
        CREATE TABLE e.filings.companies (edinet_code VARCHAR, submitter_type VARCHAR, legal_entity_number VARCHAR, capital BIGINT,
            securities_code VARCHAR, filer_name VARCHAR)
    """)
    con.executemany("INSERT INTO e.filings.companies VALUES (?, '内国法人・組合', ?, ?, ?, ?)",
                    [(f"E{i:05d}", n, capital, SEC_CODES.get(n), NAMES[n]) for i, (n, capital) in enumerate(EDINET_FILERS)])
    # 法人番号の無い提出者 (個人など) と、資本金の単位が違うことのある外国法人 (どちらも使わない)。
    # 個人は証券コードを持たせても、法人番号が無いので証券コードの表に載らない
    con.execute("INSERT INTO e.filings.companies VALUES ('E99999', '個人（組合発行者を除く）', NULL, 1000, '99990', '個人')")
    con.execute("INSERT INTO e.filings.companies VALUES ('E99998', '外国法人・組合', '1000000000002', 100000, NULL, '外国法人')")


# 証券コード (EDINET コードリストの 5 桁)。英字を含む新しい形のコードも置く
SEC_CODES = {"1000000000004": "99840", "1000000000016": "130A0"}
NAMES = {c[0]: c[1] for c in COMPANIES}

# 米国の提出者 (CIK, 会社名, ティッカー, 上場先)。同じティッカーを 2 社が持つ例と、クラスの付いたティッカーを置く
US_COMPANIES = [
    ("0000320193", "Apple Inc.", ["AAPL"], ["Nasdaq"]),
    ("0001067983", "BERKSHIRE HATHAWAY INC", ["BRK-B", "BRK-A"], ["NYSE", "NYSE"]),
    ("0000000001", "Example One", ["DUP"], ["NYSE"]),
    ("0000000002", "Example Two", ["DUP"], ["Nasdaq"]),
    ("0000000003", "No Ticker Inc", [], []),
]


def us_filings_source(path: Path) -> None:
    """us_filings のデータセットと同じ名前・列のテーブルを、手元の DuckLake に作る"""
    con = duckdb.connect()
    con.execute(f"ATTACH 'ducklake:{path}/catalog.sqlite' AS u (DATA_PATH '{path}/data/', DATA_INLINING_ROW_LIMIT 0)")
    con.execute("CREATE SCHEMA u.filings")
    con.execute("CREATE TABLE u.filings.companies (cik VARCHAR, name VARCHAR, tickers VARCHAR[], exchanges VARCHAR[])")
    con.executemany("INSERT INTO u.filings.companies VALUES (?, ?, ?, ?)", US_COMPANIES)


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "houjin").mkdir()
        source(tmp / "houjin")
        (tmp / "invoice").mkdir()
        invoice_source(tmp / "invoice")
        (tmp / "edinet").mkdir()
        edinet_source(tmp / "edinet")
        (tmp / "us").mkdir()
        us_filings_source(tmp / "us")
        shutil.rmtree(FIXTURE, ignore_errors=True)
        env = {
            **os.environ,
            "HOUJIN_BANGOU": f"ducklake:{tmp}/houjin/catalog.sqlite",
            "INVOICE_ISSUERS": f"ducklake:{tmp}/invoice/catalog.sqlite",
            "EDINET": f"ducklake:{tmp}/edinet/catalog.sqlite",
            "US_FILINGS": f"ducklake:{tmp}/us/catalog.sqlite",
            "FDL_WORKING": str(tmp / "work.sqlite"),
            "FDL_DATA_PATH": f"{FIXTURE}/",
        }
        # 入力補完の接頭辞は dbt で閾値を下げて試す
        subprocess.run(
            ["dbt", "run", "--quiet", "--vars", '{"autocomplete_leaf_companies": 2}'], cwd=ROOT, env=env, check=True
        )
        con = duckdb.connect()
        con.execute(f"ATTACH 'ducklake:sqlite:{tmp}/work.sqlite' AS c (READ_ONLY)")
        write_manifest(con)
        con.close()
        subprocess.run(
            ["node", "scripts/build-data.mjs", "--catalog", f"ducklake:sqlite:{tmp}/work.sqlite", str(FIXTURE / "assets")],
            cwd=ROOT / "worker", check=True,
        )
        subprocess.run(
            ["pnpm", "exec", "oxfmt", "test/fixture/assets/data/version.json"], cwd=ROOT / "worker", check=True
        )
        # 正引きと逆引きの表は assets/ に分けて置いたので、dbt が書いたファイルは残さない
        shutil.rmtree(FIXTURE / "forward")
        for path in (FIXTURE / "reverse").glob("companies*"):
            shutil.rmtree(path)


def write_manifest(con: duckdb.DuckDBPyConnection) -> None:
    """証券コードの表のファイルの一覧 (FIXTURE からの相対パス) を書く"""
    def files(table: str) -> list[str]:
        rows = con.execute(f"SELECT data_file FROM ducklake_list_files('c', '{table}', schema => 'reverse')").fetchall()
        return sorted(Path(f).resolve().relative_to(FIXTURE.resolve()).as_posix() for (f,) in rows)

    manifest = {"version": "019a3c4e-0000-7000-8000-000000000000", "tables": {"reverse.securities": files("securities")}}
    (FIXTURE / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()

import { describe, expect, it } from "vitest";

import {
  coreName,
  legalForm,
  levenshtein,
  nfkc,
  normalizeAddress,
  normalizeCity,
  townOf,
} from "../src/normalize";

describe("normalize", () => {
  it("法人格を分けて商号の本体を取る", () => {
    const name = nfkc("㈱ クエリア・ラボ");
    expect(legalForm(name)).toBe("株式会社");
    expect(coreName(name)).toBe("クエリアラボ");
    expect(legalForm("クエリア")).toBeNull();
  });

  it("小書きの仮名を大きい仮名に、英字を大文字に揃える", () => {
    expect(coreName(nfkc("キャリアバンク株式会社"))).toBe("キヤリアバンク");
    expect(coreName(nfkc("ｑｕｅｒｉａ合同会社"))).toBe("QUERIA");
  });

  it("ハイフン類を除く", () => {
    expect(coreName("A−B–C—D-E")).toBe("ABCDE");
  });

  it("町字番号はデータ生成側の town_of と同じ値を保つ", () => {
    expect(townOf("日本橋")).toBe(19783);
    expect(townOf("銀座")).toBe(23180);
    expect(townOf("𠮷野")).toBe(40999);
  });

  it("編集距離は文字単位", () => {
    expect(levenshtein("クエリア", "クエリ")).toBe(1);
    expect(levenshtein("あいう", "あえう")).toBe(1);
    expect(levenshtein("", "abc")).toBe(3);
  });

  it("住所は空白と先頭の郵便番号を除く", () => {
    for (const address of [
      "〒100-0014 東京都 千代田区 永田町1-7-1",
      "〒１００－００１４　東京都千代田区永田町１－７－１",
      "1000014東京都千代田区永田町1-7-1",
    ]) {
      expect(normalizeAddress(address)).toBe("東京都千代田区永田町1-7-1");
    }
    expect(normalizeAddress("紀尾井町1-3")).toBe("紀尾井町1-3");
  });

  it("町字は数字か漢数字の丁目の前まで、大字・字を除き、仮名を大きい片仮名に揃える", () => {
    expect(townOf("紀尾井町1-3")).toBe(townOf("紀尾井町一丁目3番"));
    expect(townOf("　紀尾井町３番１号")).toBe(townOf("紀尾井町"));
    expect(townOf("大字旭字岱351番地")).toBe(townOf("旭岱351"));
    expect(townOf("大平町字八ッ幡1")).toBe(townOf("大平町八ツ幡1"));
    expect(townOf("烏丸通錦小路上る手洗水町670")).toBe(townOf("烏丸通錦小路上ル手洗水町670"));
    expect(townOf("一番町1")).not.toBeNull();
    expect(townOf("紀尾井町")).not.toBe(townOf("麹町"));
    expect(townOf("1234番地")).toBeNull();
    expect(townOf("")).toBeNull();
  });

  it("市区町村名の表記揺れは文字数を変えずに小書きの仮名と異体字を揃える", () => {
    expect(normalizeCity("神奈川県横浜市保土ヶ谷区")).toBe(
      normalizeCity("神奈川県横浜市保土ケ谷区"),
    );
    expect(normalizeCity("神奈川県茅ケ崎市")).toBe(normalizeCity("神奈川県茅ヶ崎市"));
    expect(normalizeCity("宮城県塩釜市")).toBe(normalizeCity("宮城県塩竈市"));
    expect(normalizeCity("宮城県塩竃市")).toBe(normalizeCity("宮城県塩竈市"));
    expect(normalizeCity("北海道桧山郡江差町")).toBe(normalizeCity("北海道檜山郡江差町"));
    expect(normalizeCity("長崎県諌早市")).toBe(normalizeCity("長崎県諫早市"));
    expect(normalizeCity("福岡県粕屋郡須恵町")).toBe(normalizeCity("福岡県糟屋郡須惠町"));
    expect(normalizeCity("新潟県北蒲原郡聖篭町")).toBe(normalizeCity("新潟県北蒲原郡聖籠町"));
    expect(normalizeCity("宮城県塩釜市新浜町2丁目1番3号").length).toBe(
      "宮城県塩釜市新浜町2丁目1番3号".length,
    );
  });
});

import { describe, expect, it } from "vitest";

import { coreName, legalForm, levenshtein, nfkc, normalizeAddress, townOf } from "../src/normalize";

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
});

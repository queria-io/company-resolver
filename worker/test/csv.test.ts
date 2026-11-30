import { describe, expect, it } from "vitest";

import { csvLine, parseCsv } from "../src/csv";

const rows = async (...chunks: string[]) => {
  const out: string[][] = [];
  for await (const row of parseCsv(
    (async function* () {
      yield* chunks;
    })(),
  )) {
    out.push(row);
  }
  return out;
};

describe("parseCsv", () => {
  it("引用符の中の区切り・改行・二重の引用符を読み、BOM と CRLF を扱う", async () => {
    expect(await rows('﻿name,address\r\n"A, ""B""",東京\r\n"改\n行",\r\n')).toEqual([
      ["name", "address"],
      ['A, "B"', "東京"],
      ["改\n行", ""],
    ]);
  });

  it("分割の境目が値や CRLF の途中でも同じ行になる", async () => {
    expect(await rows("na", "me\r", '\n"x', '""', 'y"', ",z")).toEqual([["name"], ['x"y', "z"]]);
  });
});

describe("csvLine", () => {
  it("区切り・引用符・改行を含む値だけを引用符で囲む", () => {
    expect(csvLine(["a", 'b"c', "d,e", null, 1])).toBe('a,"b""c","d,e",,1\r\n');
  });
});

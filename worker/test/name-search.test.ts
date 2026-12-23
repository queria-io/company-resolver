import { expect, it } from "vitest";

import type { Client } from "../src/assets";
import type { Row } from "../src/forward";
import { nameCandidates, nameSearch } from "../src/name-search";

const rowOf = (legal_entity_number: string, former: string | null = null): Row => ({
  legal_entity_number,
  former,
  core: "",
  name: "",
  legal_form: null,
  local_government_code: null,
  town: null,
});

/** 語ごとの df を渡し、引いた語と市区町村を記録する。どの語にも、今の商号の行と旧商号の行が 1 つずつ一致する */
function fakeIndex(dfs: Record<string, number>) {
  const reads: { terms: string; cities?: readonly string[] }[] = [];
  const index = {
    terms: async () => Object.entries(dfs).map(([text, df]) => ({ text, df, idf: 1 })),
    matches: async (
      terms: { text: string }[],
      options?: { where: { local_government_code: readonly string[] } },
    ) => {
      reads.push({
        terms: terms.map((term) => term.text).join(),
        cities: options?.where.local_government_code,
      });
      return terms.length
        ? [
            { row: rowOf("1"), terms },
            { row: rowOf("2", "旧商号"), terms },
          ]
        : [];
    },
  } as unknown as Client["exact_names"]["byText"];
  return { index, reads };
}

it("出現する法人が少ない順に、同数なら語の順に選び、語の数を上限までにする", async () => {
  const { index, reads } = fakeIndex(
    Object.fromEntries(["j", "i", "h", "g", "f", "e", "d", "c", "b"].map((text) => [text, 0])),
  );
  const { queryScore } = await nameCandidates(index, "", { cities: [], former: true });
  expect(reads).toEqual([{ terms: "b,c,d,e,f,g,h,i", cities: undefined }]);
  expect(queryScore).toBe(nameSearch.termsPerQuery);
});

it("全国では累積文書数が上限ちょうどまでの語を、市区町村では選んだ語をすべて引く", async () => {
  const { index, reads } = fakeIndex({
    over: nameSearch.unfilteredDf,
    last: nameSearch.unfilteredDf - 1,
    first: 1,
  });
  const found = await nameCandidates(index, "", { cities: ["13101"], former: true });
  expect(reads).toEqual([
    { terms: "first,last", cities: undefined },
    { terms: "first,last,over", cities: ["13101"] },
  ]);
  expect(found.unfiltered[0].score).toBe(2);
  expect(found.filtered[0].score).toBe(3);
  expect(found.queryScore).toBe(3);
});

it("一致度は、その行に一致した語だけの IDF を足した値になる", async () => {
  const terms = [
    { text: "a", df: 1, idf: 5 },
    { text: "b", df: 1, idf: 2 },
  ];
  const index = {
    terms: async () => [...terms],
    matches: async () => [
      { row: rowOf("1"), terms },
      { row: rowOf("2"), terms: [terms[1]] },
    ],
  } as unknown as Client["exact_names"]["byText"];
  const found = await nameCandidates(index, "", { cities: [], former: true });
  expect(found.unfiltered.map((hit) => hit.score)).toEqual([7, 2]);
  expect(found.queryScore).toBe(7);
});

it("市区町村が無ければ全国の候補を使い、former が false なら旧商号の行を除く", async () => {
  const { index } = fakeIndex({ a: 1 });
  const found = await nameCandidates(index, "", { cities: [], former: false });
  expect(found.unfiltered.map((hit) => hit.row.legal_entity_number)).toEqual(["1"]);
  expect(found.filtered).toBe(found.unfiltered);
});

it("索引にある語が無ければ queryScore は null", async () => {
  const { index } = fakeIndex({});
  expect(await nameCandidates(index, "", { cities: [], former: true })).toEqual({
    unfiltered: [],
    filtered: [],
    queryScore: null,
  });
});

import { expect, it } from "vitest";
import { acceptance, validateSample } from "../bench/acceptance";

it("checks exact counts before rounding", () => {
  expect(acceptance({ n: 5000, matched: 3500, matchedCorrect: 3497 }).failures).toEqual([]);
  expect(acceptance({ n: 5000, matched: 3500, matchedCorrect: 3496 }).failures).toEqual([
    "precision",
  ]);
  expect(acceptance({ n: 5000, matched: 3499, matchedCorrect: 3499 }).failures).toEqual([
    "coverage",
  ]);
  expect(acceptance({ n: 3000, matched: 2999, matchedCorrect: 2999 }).failures).toEqual(["sample"]);
  expect(acceptance({ n: 3000, matched: 3000, matchedCorrect: 2997 }).failures).toEqual([]);
});

it("keeps rejections separate from wrong matches", () => {
  expect(acceptance({ n: 5, matched: 0, matchedCorrect: 0 })).toMatchObject({
    precision: null,
    review: 5,
    incorrect: 0,
  });
  expect(() => acceptance({ n: 1, matched: 2, matchedCorrect: 1 })).toThrow();
});

it("requires distinct reference numbers and both input fields", () => {
  const row = { truth: "7000012050002", name: "国税庁", address: "東京都" };
  validateSample([row]);
  for (const rows of [
    [],
    [row, row],
    [{ ...row, truth: "" }],
    [{ ...row, address: null }],
    [{ ...row, name: " " }],
  ]) {
    expect(() => validateSample(rows)).toThrow();
  }
});

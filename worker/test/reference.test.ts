import { expect, it } from "vitest";
import { auditReference, type RecordAtDate } from "../bench/reference";

const cities = [
  { local_government_code: "001", prefecture: "甲県", city_and_county: "○○市" },
  { local_government_code: "002", prefecture: "乙県", city_and_county: "□□市" },
];
const row = { truth: "9000000000000", name: "医療法人社団あおい", address: "甲県○○市" };
const now: RecordAtDate = { source: "current", name: row.name, code: "001" };
const past: RecordAtDate = { source: "history", name: "学校法人みどり", code: "002" };

it("separates invalid or missing numbers from closures", () => {
  expect(auditReference({ ...row, truth: "1000000000000" }, [], cities)).toEqual([
    "invalid_number",
  ]);
  expect(auditReference(row, [], cities)).toEqual(["absent"]);
  expect(auditReference(row, [{ ...now, source: "closed" }], cities)).toEqual(["closed"]);
  expect(auditReference(row, [now], cities)).toEqual([]);
});

it("keeps the name and municipality in the same historical row", () => {
  const old = { ...row, name: past.name, address: "乙県□□市" };
  expect(auditReference(old, [now, past], cities)).toEqual(["historical_pair"]);
  expect(auditReference(old, [past], cities)).toEqual(["history_only", "historical_pair"]);
  expect(auditReference({ ...row, name: past.name }, [now, past], cities)).toEqual([
    "split_history",
  ]);
  expect(auditReference({ ...row, name: "学校法人あおい" }, [now, past], cities)).toEqual([
    "form_mismatch",
  ]);
});

it("separates body, form, and location without guessing a municipality", () => {
  expect(auditReference({ ...row, name: "医療法人財団あおい" }, [now], cities)).toEqual([
    "form_mismatch",
  ]);
  expect(auditReference({ ...row, name: "医療法人社団みどり" }, [now], cities)).toEqual([
    "core_mismatch",
  ]);
  expect(auditReference({ ...row, address: "乙県" }, [now], cities)).toEqual([
    "missing_city",
    "prefecture_mismatch",
  ]);
  expect(auditReference({ ...row, address: "乙県□□市" }, [now], cities)).toEqual(["city_mismatch"]);
  expect(auditReference({ ...row, address: null }, [now], cities)).toEqual(["missing_city"]);
});

it("keeps a recognized abbreviation distinct from missing or conflicting forms", () => {
  expect(auditReference({ ...row, name: "（医社）あおい" }, [now], cities)).toEqual([
    "abbreviated_form",
  ]);
  expect(auditReference({ ...row, name: "(医財)あおい" }, [now], cities)).toEqual([
    "abbreviated_form",
    "form_mismatch",
  ]);
  expect(auditReference({ ...row, name: "(社)あおい" }, [now], cities)).toContain("missing_form");
});

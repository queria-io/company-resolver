import { describe, expect, it } from "vitest";
import { checkLifecycle } from "../scripts/job-lifecycle";

const rule = (prefix = "jobs/", maxAge = 604800) => ({
  enabled: true,
  conditions: { prefix },
  deleteObjectsTransition: { condition: { type: "Age", maxAge } },
});

describe("jobs/ の削除規則", () => {
  it("無関係な規則と同居できる", () => {
    const rules = [
      rule(),
      rule("old/", 86400),
      { enabled: true, conditions: {}, abortMultipartUploadsTransition: {} },
    ];
    for (const value of [rules, { rules }, { success: true, result: { rules } }]) {
      expect(() => checkLifecycle([value, { rules: [] }])).not.toThrow();
    }
  });
  it.each([
    { rules: [] },
    { rules: [{ ...rule(), enabled: false }] },
    { rules: [rule("jobs/", 86400)] },
    { rules: [rule("jobs/id/")] },
    { rules: [rule(), rule("")] },
    { rules: [rule(), rule("jobs/id/")] },
    { rules: [rule(), rule()] },
    { success: false, result: { rules: [rule()] } },
  ])("不足・重複・失敗を拒否する %j", (input) => {
    expect(() => checkLifecycle([input, { rules: [] }])).toThrow();
  });
});

it("ロック未確認と削除を妨げるロックを拒否する", () => {
  const rules = [rule()];
  const lock = { enabled: true, condition: { type: "Indefinite" } };
  expect(() => checkLifecycle([{ rules }])).toThrow();
  for (const prefix of [undefined, "jobs/", "jobs/id/"]) {
    expect(() => checkLifecycle([{ rules }, { rules: [{ ...lock, prefix }] }])).toThrow();
  }
  expect(() =>
    checkLifecycle([
      { rules },
      {
        rules: [
          { ...lock, enabled: false },
          { ...lock, prefix: "old/" },
        ],
      },
    ]),
  ).not.toThrow();
});

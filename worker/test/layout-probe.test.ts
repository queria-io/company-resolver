import { expect, it } from "vitest";
import { open } from "static-db-builder";
import { createProbe, type Summary } from "../src/layout-probe";

import { destination } from "../src/search-spec";

const revision = "a".repeat(64);
const ordinary = { buckets: 1, sizes: [10], large: {} };
const plan = {
  revision,
  candidate: "b".repeat(64),
  tables: {
    byName: ordinary,
    byText_terms: ordinary,
    byText_rare: { buckets: 1, sizes: [0, 25], large: { private: 1 } },
  },
};
const manifest = {
  version: "v",
  sdb: 1,
  tables: Object.fromEntries(
    Object.keys(plan.tables).map((name) => [
      name,
      { kind: "hash", key: "key", buckets: 1, path: "data/" + name, hash: "bucket[1]" },
    ]),
  ),
} as const;
async function run(
  probe: ReturnType<typeof createProbe>,
  kind: "single" | "batch",
  pin = revision,
) {
  const log = { reads: 1, bytes: 42 };
  const { reader, finish } = probe.start(log, kind);
  const db = reader({ ...manifest, revision: pin } as Parameters<typeof open>[0], destination);
  const read = async () => [];
  await db.getMany(read, "byText_terms", ["secret", "other"]);
  await db.get(read, "byText_terms", "secret");
  const stream = Object.assign(async () => [], { uncached: true as const });
  // Extra lookups use the same table as cached exact matches.
  await db.get(read, "byName", "extra");
  await db.get(read, "byName", "extra");
  await db.get(stream, "byName", "extra");
  await db.get(stream, "byText_rare", "private");
  await db.get(stream, "byText_rare", "private");
  await db.get(stream, "byText_rare", "missing");

  finish();
  finish();
}
it("集計は20要求ごと。版違いと未完了分は含めず、単件とバッチを分ける", async () => {
  const rows: Summary[] = [];
  const probe = createProbe(plan, (x) => rows.push(x));
  await run(probe, "single", "wrong");
  await run(probe, "batch");
  for (let i = 0; i < 19; i++) await run(probe, "single");
  expect(rows).toEqual([]);
  await run(probe, "single");
  expect(rows).toEqual([
    {
      revision,
      candidate: plan.candidate,
      kind: "single",
      count: 20,
      bytes: 840,
      reads: 20,
      estimatedBytes: 2440,
      estimatedReads: 120,
    },
  ]);
});
it("集計先の失敗は検索に返さない", async () => {
  let calls = 0;
  const probe = createProbe(plan, () => {
    calls++;
    throw Error("unavailable");
  });
  for (let i = 0; i < 20; i++) await run(probe, "batch");
  expect(calls).toBe(1);
});
it("専用ファイルがないサイズ表を拒否する", () => {
  expect(() =>
    createProbe(
      { ...plan, tables: { ...plan.tables, byText_rare: { ...ordinary, large: { private: 1 } } } },
      () => {},
    ),
  ).toThrow("invalid size table");
});

it("地域指定を読み手に渡し、変更のない地域ファイルの費用は実測のまま残す", async () => {
  const rows: Summary[] = [];
  const probe = createProbe(plan, (x) => rows.push(x));
  const layout = {
    ...manifest,
    revision,
    filtered: { byText_rare: { common: 1 } },
    tables: {
      ...manifest.tables,
      byText_rare: { ...manifest.tables.byText_rare, filterBy: "region" },
      byText_hot: {
        kind: "region",
        group: "key",
        region: "region",
        buckets: 1,
        algorithm: "text-hash",
        hash: "bucket[1]",
        path: "data/byText_hot",
      },
    },
  } as const;
  const expected = { key: "common", region: "north" };
  const read = async <T>() => [expected, { key: "common", region: "south" }] as T[];
  for (let i = 0; i < 20; i++) {
    const { reader, finish } = probe.start({ reads: 1, bytes: 42 }, "single");
    const db = reader(layout as Parameters<typeof open>[0], destination);
    const filter = new Set(["north"]);
    const results =
      i % 2
        ? db.get(read, "byText_rare", "common", filter)
        : db.getMany(read, "byText_rare", ["common"], filter);
    expect(await results).toEqual([expected]);
    finish();
  }
  expect(rows[0]).toMatchObject({ estimatedBytes: 840, estimatedReads: 20 });
});

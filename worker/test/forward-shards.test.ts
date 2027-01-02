import { search } from "../src/sdb.generated.ts";
import { hash, open, plan, verifyLayout } from "static-db-builder/engine/parquet/internals";
import { expect, it } from "vitest";
import { createClient } from "static-db-builder/client";
import { compressors } from "../src/snapshot";
import { parquetReadObjects } from "hyparquet";
import type { Row } from "../src/forward";

import fixtures from "virtual:index-fixture";

import { BUILD, LOCAL } from "./local";
/** SDB は Parquet のファイルを data/parquet/ に置く */
const destination = { ...search.destination, path: search.destination.path + "/parquet" };
const readManifest = () =>
  JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
const tables = plan(search.indexes);

it("正引きの各行から求めた分割先が、ビルド済みのファイル名と一致する", async () => {
  const layout = readManifest().engines.parquet.metadata;
  for (const [name, shard] of Object.entries(tables)) {
    if (shard.kind !== "hash") continue;
    const folder = `${BUILD}parquet/${name.replaceAll(".", "/")}`;
    const files = Object.keys(fixtures).filter((path) => path.startsWith(`${folder}/`));
    expect(files.length, name).toBeGreaterThan(0);
    for (const file of files) {
      const rows = (await parquetReadObjects({ file: fixtures[file], compressors })) as Record<
        string,
        string
      >[];
      expect(rows.length, file).toBeGreaterThan(0);
      for (const row of rows) {
        const key = row[shard.key];
        const fileNumber = layout.large?.[name]?.[key];
        expect(file).toBe(
          `${folder}/${typeof fileNumber === "number" ? fileNumber : hash(key, layout.tables[name].buckets)}.parquet`,
        );
      }
    }
  }
});

it("不正な分割数と欠落した必須表を拒否する", () => {
  const layout = readManifest().engines.parquet.metadata;
  expect(verifyLayout(tables, layout, destination)).toBe(LOCAL);
  layout.tables["exact_names.byName"].buckets = 0;
  expect(() => verifyLayout(tables, layout, destination)).toThrow("invalid partition count");
  delete layout.tables["exact_names.byName"];
  expect(() => verifyLayout(tables, layout, destination)).toThrow(
    "incompatible index exact_names.byName",
  );
});

it("索引の列の型や列数が目録と異なるときは読み込まない", async () => {
  const manifest = readManifest();
  const load = async () =>
    (
      await createClient(search, {
        files: async (path) => fixtures["assets/" + path],
        manifest,
      })
    ).cities.all();
  expect((await load()).length).toBeGreaterThan(0);
  manifest.engines.parquet.metadata.columns["cities.all"][0][1] = "INVALID";
  await expect(load()).rejects.toThrow(/incompatible columns/);
  manifest.engines.parquet.metadata.columns["cities.all"].shift();
  await expect(load()).rejects.toThrow(/incompatible columns/);
});
it("市区町村コードの論理型が違う目録を、表の取得前に拒否する", async () => {
  const manifest = readManifest();
  manifest.engines.parquet.metadata.logical["cities.all"].local_government_code.kind = "integer";
  await expect(
    createClient(search, {
      manifest,
      files: async () => {
        throw Error("unexpected file read");
      },
    }),
  ).rejects.toThrow(/incompatible logical column cities.all.local_government_code/);
});
it("検索に使う行の列が揃っている", () => {
  const layout = readManifest().engines.parquet.metadata;
  const required: Record<
    Exclude<keyof Row, "close_date" | "successor_legal_entity_number">,
    boolean
  > = {
    name: true,
    legal_form: true,
    town: true,
    historical_conflict: true,
    legal_entity_number: true,
    core: true,
    former: true,
    local_government_code: true,
  };
  const names = ["exact_names.byName", "exact_names.byText.rare"];
  if (Object.keys(layout.filtered["exact_names.byText.rare"]).length)
    names.push("exact_names.byText.hot");
  else expect(layout.columns["exact_names.byText.hot"]).toEqual([]);
  for (const key of names)
    expect(layout.columns[key].map(([name]: string[]) => name)).toEqual(
      expect.arrayContaining(Object.keys(required)),
    );
});
it("比較する2版の目録からそれぞれの完全一致と転置表の分割数を使う", async () => {
  const release = (buckets: number) => {
    const layout = readManifest().engines.parquet.metadata;
    for (const name of ["exact_names.byName", "exact_names.byText.rare"]) {
      layout.tables[name].buckets = buckets;
      layout.tables[name].hash = `bucket[${buckets}]`;
    }
    layout.version = "v" + buckets;
    return { index: open(layout, destination) };
  };
  const old = release(1);
  const next = release(2);
  const paths: string[] = [];
  const read = async (path: string) => {
    paths.push(path);
    return [];
  };
  for (const { index } of [old, next, old]) {
    await index.get(read, "exact_names.byName", "C");
    await index.get(read, "exact_names.byText.rare", "C");
  }
  expect(paths).toEqual(
    [0, 1, 0].flatMap((i) => [
      `data/parquet/exact_names/byName/${i}.parquet`,
      `data/parquet/exact_names/byText/rare/${i}.parquet`,
    ]),
  );
});

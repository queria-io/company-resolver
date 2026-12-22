import { search } from "../src/sdb.generated.ts";
import { plan, open, verifyLayout, hash } from "static-db-builder";
import { expect, it } from "vitest";
import { createClient } from "static-db-builder/client";
import { compressors } from "@queria-io/fdl";
import { parquetReadObjects } from "hyparquet";
import type { Row } from "../src/forward";

import fixtures from "virtual:index-fixture";

import { indexFiles, type IndexEnv } from "../src/assets";

import { LOCAL } from "./local";
const { destination } = search;
const tables = plan(search.indexes);

it("正引きの各行から求めた分割先が、ビルド済みのファイル名と一致する", async () => {
  const manifest = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
  for (const [name, shard] of Object.entries(tables)) {
    if (shard.kind !== "hash") continue;
    const files = Object.keys(fixtures).filter((path) => path.startsWith(`assets/data/${name}/`));
    expect(files.length, name).toBeGreaterThan(0);
    for (const file of files) {
      const rows = (await parquetReadObjects({ file: fixtures[file], compressors })) as Record<
        string,
        string
      >[];
      expect(rows.length, file).toBeGreaterThan(0);
      for (const row of rows) {
        const key = row[shard.key];
        const fileNumber = manifest.large?.[name]?.[key];
        expect(file).toBe(
          `assets/data/${name}/${typeof fileNumber === "number" ? fileNumber : hash(key, manifest.tables[name].buckets)}.parquet`,
        );
      }
    }
  }
});

it("不正な分割数と欠落した必須表を拒否する", () => {
  const manifest = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
  expect(verifyLayout(tables, manifest, destination)).toBe(LOCAL);
  manifest.tables.exact_names_byName.buckets = 0;
  expect(() => verifyLayout(tables, manifest, destination)).toThrow("invalid partition count");
  delete manifest.tables.exact_names_byName;
  expect(() => verifyLayout(tables, manifest, destination)).toThrow(
    "incompatible index exact_names_byName",
  );
});

it("索引の列の型や列数が目録と異なるときは読み込まない", async () => {
  const manifest = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
  const load = async () =>
    (
      await createClient(search, {
        files: async (path) => fixtures["assets/" + path],
        manifest,
      })
    ).cities.all();
  expect((await load()).length).toBeGreaterThan(0);
  manifest.columns.cities_all[0][1] = "INVALID";
  await expect(load()).rejects.toThrow(/incompatible columns/);
  manifest.columns.cities_all.shift();
  await expect(load()).rejects.toThrow(/incompatible columns/);
});
it("市区町村コードの論理型が違う目録を、表の取得前に拒否する", async () => {
  const manifest = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
  manifest.logical.cities_all.local_government_code.kind = "integer";
  await expect(
    createClient(search, {
      manifest,
      files: async () => {
        throw Error("unexpected file read");
      },
    }),
  ).rejects.toThrow(/incompatible logical column cities_all.local_government_code/);
});
it("検索に使う行の列が揃っている", () => {
  const manifest = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
  const required: Record<keyof Row, boolean> = {
    name: true,
    legal_form: true,
    town: true,
    legal_entity_number: true,
    core: true,
    former: true,
    local_government_code: true,
  };
  const names = ["exact_names_byName", "exact_names_byText_rare"];
  if (Object.keys(manifest.filtered.exact_names_byText_rare).length)
    names.push("exact_names_byText_hot");
  else expect(manifest.columns.exact_names_byText_hot).toEqual([]);
  for (const key of names)
    expect(manifest.columns[key].map(([name]: string[]) => name)).toEqual(
      expect.arrayContaining(Object.keys(required)),
    );
});
it("R2 は固定した版のパスとバインディングが必要", async () => {
  const target = {
    host: "r2",
    path: "db/v1",
    manifest: "meta.json",
    pin: { version: "v1" },
  } as const;
  const env = {
    INDEX_BUCKET: {
      get: async (key: string) => (key === "db/v1/meta.json" ? new Response("v1") : null),
    },
  } as unknown as IndexEnv;
  const read = indexFiles(env, target);
  expect(new TextDecoder().decode((await read("db/v1/meta.json"))!)).toBe("v1");
  expect(await read("db/v1/missing")).toBeNull();
  expect(() => indexFiles({} as IndexEnv, target)).toThrow(/INDEX_BUCKET/);
  expect(() => indexFiles(env, { ...target, path: "db/v2" })).toThrow(/versioned/);
});

it("比較する2版の目録からそれぞれの完全一致と転置表の分割数を使う", async () => {
  const release = (buckets: number) => {
    const manifest = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
    for (const name of ["exact_names_byName", "exact_names_byText_rare"]) {
      manifest.tables[name].buckets = buckets;
      manifest.tables[name].hash = `bucket[${buckets}]`;
    }
    manifest.version = "v" + buckets;
    return { index: open(manifest, destination) };
  };
  const old = release(1);
  const next = release(2);
  const paths: string[] = [];
  const read = async (path: string) => {
    paths.push(path);
    return [];
  };
  for (const { index } of [old, next, old]) {
    await index.get(read, "exact_names_byName", "C");
    await index.get(read, "exact_names_byText_rare", "C");
  }
  expect(paths).toEqual(
    [0, 1, 0].flatMap((i) => [
      `data/exact_names_byName/${i}.parquet`,
      `data/exact_names_byText_rare/${i}.parquet`,
    ]),
  );
});

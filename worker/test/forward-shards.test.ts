import { expect, it } from "vitest";

import fixtures from "virtual:index-fixture";

import { rowReader } from "../src/assets";
import shards from "../src/forward-shards.json";
import { shardOf } from "../src/normalize";

it("正引きの各行から求めた分割先が、ビルド済みのファイル名と一致する", async () => {
  const read = rowReader(async (path) => fixtures[path], { reads: 0, bytes: 0 });
  for (const { name, shard } of [shards.exact, shards.gram, shards.rare]) {
    const files = Object.keys(fixtures).filter((path) => path.startsWith(`assets/data/${name}/`));
    expect(files.length, name).toBeGreaterThan(0);
    for (const file of files) {
      const rows = await read<Record<string, string>>(file, false);
      expect(rows.length, file).toBeGreaterThan(0);
      for (const row of rows) {
        expect(file).toBe(`assets/data/${name}/${shardOf(row[shard.key], shard.n)}.parquet`);
      }
    }
  }
});

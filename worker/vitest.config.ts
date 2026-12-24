import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig, type Plugin } from "vitest/config";

const FIXTURE_DIR = join(import.meta.dirname, "test/fixture");
const MODULE_ID = "virtual:index-fixture";

/** テストの索引 (test/fixture/ の Parquet と目録) を { 相対パス: ArrayBuffer } として import できるようにする */
const indexFixture: Plugin = {
  name: "index-fixture",
  resolveId: (id) => (id === MODULE_ID ? `\0${MODULE_ID}` : null),
  load(id) {
    if (id !== `\0${MODULE_ID}`) return null;
    const files = readdirSync(FIXTURE_DIR, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".parquet") || f.endsWith(".json") || f.endsWith(".sql"))
      .map((f) => [
        relative(FIXTURE_DIR, join(FIXTURE_DIR, f)),
        readFileSync(join(FIXTURE_DIR, f)).toString("base64"),
      ]);
    const entries = files
      .map(
        ([path, b64]) =>
          `${JSON.stringify(path)}: Uint8Array.from(atob("${b64}"), (c) => c.charCodeAt(0)).buffer`,
      )
      .join(",\n");
    return `export default {${entries}};`;
  },
};

/** 小さな fixture では 3 法人以上に現れる語を地域検索に回す */
const smallSearchLimit: Plugin = {
  name: "small-search-limit",
  enforce: "pre",
  transform(code, id) {
    if (!id.endsWith("/src/name-search.ts")) return null;
    const limit = /unfilteredDf: (10_000|10000|1e4)/;
    if (!limit.test(code)) throw Error("unfilteredDf was not found");
    return code.replace(limit, "unfilteredDf: 2");
  },
};

export default defineConfig({
  test: { exclude: ["bench/**", "node_modules/**"] },
  plugins: [
    indexFixture,
    smallSearchLimit,
    cloudflareTest({
      // cloudflare.config.ts を mode test で読む (本番と同じ互換日付とバインディング)
      config: true,
      // 証券コードの表は test/fixture/ (test/make-fixture.py) を R2 の fixture/ に置いて読む
      // 正引きと逆引きの索引は test/fixture/assets/ を静的アセットとして読む
      miniflare: {
        // 本番は data.queria.io を GATEWAY で読む。テストは DATA_URL を空にして R2 の DATA を読む
        bindings: { DATA_SOURCE: "fixture/manifest.json", DATA_URL: "" },
        r2Buckets: ["DATA", "TEST_INDEX"],
        serviceBindings: { GATEWAY: () => new Response(null, { status: 404 }) },
        // 本番は queria.io の照合の Worker。テストはすべての呼び出しを Pro のキーとして通す
        // (断る場合は test/keys.test.ts が KEYS を差し替えて試す)
        workers: [
          {
            name: "queria-api-keys",
            modules: true,
            script: `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  check() { return { ok: true, tier: "pro" }; }
}`,
          },
        ],
        assets: { directory: join(FIXTURE_DIR, "assets"), binding: "ASSETS" },
      },
    }),
  ],
});

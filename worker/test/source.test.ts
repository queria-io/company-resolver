import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { r2Store } from "../src/snapshot";

import { loadIndex, type StoreAt } from "../src/source";

const ID = "019a3c4e-7b21-7f3a-9c55-2f0d8e1a4b6c";

/** prefix の下に、1 つのバージョンを公開した FDL のデータセットを置いた R2 */
const dataset = (prefix: string, ...tableFiles: object[]): StoreAt => {
  const path = `commits/${ID}.json`;
  const manifest = JSON.stringify({
    $schema: "https://fdl.queria.io/profiles/2/datapackage.json",
    "fdl:id": "01900000-0000-7000-8000-000000000001",
    name: "company_resolver",
    "fdl:commit": ID,
    created: "2026-12-25T00:00:00Z",
    resources: [{ name: "reverse.securities", "fdl:files": tableFiles }],
  });
  const hash = "sha256:" + createHash("sha256").update(manifest).digest("hex");
  const files: Record<string, string> = {
    [`${prefix}datapackage.json`]: JSON.stringify({
      name: "company_resolver",
      resources: [{ path, hash, "fdl:version": "1.0.0", "fdl:commit": ID }],
    }),
    [prefix + path]: manifest,
  };
  const bucket = {
    get: async (key: string) => (key in files ? new Response(files[key]) : null),
  } as unknown as R2Bucket;
  return (p) => r2Store(bucket, p);
};

const FILE = { path: "tables/reverse/securities/a.parquet", rows: 1, bytes: 10 };

describe("loadIndex", () => {
  it("最新のバージョンの目録からファイルを引く", async () => {
    expect(await loadIndex(dataset("r/", FILE), "r/", () => {})).toMatchObject({
      version: ID,
      tables: { "reverse.securities": [{ key: FILE.path, rows: 1, bytes: 10 }] },
    });
  });

  it("削除ファイルも引く (読むときに削除した行を除く)", async () => {
    const deletes = { path: "tables/d.parquet", rows: 1, bytes: 1 };
    expect(await loadIndex(dataset("s/", { ...FILE, deletes }), "s/", () => {})).toMatchObject({
      tables: { "reverse.securities": [{ key: FILE.path, deletes: { key: deletes.path } }] },
    });
  });
});

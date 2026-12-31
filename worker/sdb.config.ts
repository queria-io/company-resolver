import { fdlSource } from "@queria-io/fdl-files/sdb";
import { describeSource } from "static-db-builder/build";
import { httpPublished, type Config } from "static-db-builder/config";
import { all, exact, inverted } from "static-db-builder/engine/parquet";
import { r2 } from "static-db-builder/host/r2";
import { workersAssets } from "static-db-builder/host/workers-assets";

import { searchCheck } from "./scripts/check-search.ts";
import { withCompanies } from "./scripts/company-source.ts";
import { nameSearch } from "./src/name-search.ts";

const fdl = fdlSource(describeSource);
const assets = workersAssets({ directory: "./public/data" });
// SDB_HOST=r2 では R2 に置く索引を作る。Worker と別に sdb deploy で更新する
const stored = process.env.SDB_HOST === "r2";
const manifest = "version.json";

export default {
  source: withCompanies(
    fdl("https://data.queria.io/datasets/queria/company_resolver/", {
      version: process.env.SDB_FDL_VERSION,
      schema: "forward",
    }),
  ),
  indexes: {
    // 商号の本体から法人を引く。同じ商号の並びは市区町村、法人番号の順
    exact_names: {
      byName: exact("core", { order: ["local_government_code", "legal_entity_number"] }),
      byText: inverted("core", {
        document: "legal_entity_number",
        filterBy: "local_government_code",
        order: ["local_government_code", "legal_entity_number"],
        // core は正規化済み。問い合わせも同じ規則 (coreName) で正規化してから引く
        normalize: [],
        access: nameSearch,
      }),
    },
    // 閉鎖した法人。商号の本体が同じ法人だけを引く
    closed_names: {
      byName: exact("core", { order: ["local_government_code", "legal_entity_number"] }),
    },
    cities: { all: all({ order: ["local_government_code"] }) },
    public_bodies: { all: all({ order: ["legal_entity_number"] }) },
    autocomplete_dense_prefixes: { all: all({ order: ["prefix"] }) },
    autocomplete_top_candidates: { byPrefix: exact("prefix", { order: ["rank"] }) },
    autocomplete_leaf_candidates: {
      byLeaf: exact("leaf", {
        order: ["length(key)", "kind = 'furigana'", "legal_entity_number"],
      }),
    },
    // 法人番号から法人を引く (/v1/reverse)
    companies: { byNumber: exact("legal_entity_number") },
  },
  host: stored
    ? r2({
        accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
        bucket: process.env.R2_INDEX_BUCKET ?? "company-resolver-index-stg",
      })
    : assets,
  ...(stored && { output: "./src/sdb.r2.generated.ts" }),
  manifest,
  check: stored
    ? // 使用中の索引と比較し、応答が変わった問い合わせが 1 割を超えたら切り替えない
      searchCheck({ maxChanged: 0.1 })
    : searchCheck({
        reference:
          process.env.SDB_INITIAL_BUILD === "1"
            ? false
            : httpPublished(
                new URL(
                  "/_sdb/",
                  process.env.SDB_PUBLISHED_ORIGIN ?? "https://company-resolver.queria.io/",
                ),
                process.env.SDB_PUBLISHED_TOKEN ?? "",
                { host: assets, path: "data", manifest, pin: { bundled: true } },
              ),
      }),
} satisfies Config<{ name: string; address?: string | null }>;

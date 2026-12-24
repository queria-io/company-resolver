import { httpPublished, type Config } from "static-db-builder/config";
import { all, exact, inverted } from "static-db-builder/engine/parquet";
import { workersAssets } from "static-db-builder/host/workers-assets";
import { fdl } from "static-db-builder/source/fdl";

import { searchCheck } from "./scripts/check-search.ts";
import { withCompanies } from "./scripts/company-source.ts";
import { nameSearch } from "./src/name-search.ts";

const host = workersAssets({ directory: "./public/data" });
const manifest = "version.json";

export default {
  source: withCompanies(
    fdl("https://data.queria.io/datasets/queria/company_resolver/", {
      version: process.env.SDB_FDL_VERSION,
    }),
  ),
  schema: "forward",
  indexes: {
    // 商号の本体から法人を引く。同じ商号の並びは市区町村、法人番号の順
    exact_names: {
      byName: exact("core", { order: ["local_government_code", "legal_entity_number"] }),
      byText: inverted("core", {
        document: "legal_entity_number",
        filterBy: "local_government_code",
        order: ["local_government_code", "legal_entity_number"],
        access: nameSearch,
      }),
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
  host,
  manifest,
  check: searchCheck(
    process.env.SDB_INITIAL_BUILD === "1"
      ? null
      : httpPublished(
          new URL(
            "/_sdb/",
            process.env.SDB_PUBLISHED_ORIGIN ?? "https://company-resolver.queria.io/",
          ),
          process.env.SDB_PUBLISHED_TOKEN ?? "",
          { host, path: "data", manifest, pin: { bundled: true } },
        ),
  ),
} satisfies Config<{ name: string; address?: string | null }>;

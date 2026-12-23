import * as client from "@queria-io/fdl";
import { all, exact, fdl, fullText, httpPublished, type Config } from "static-db-builder/config";

import { searchCheck } from "./scripts/check-search.ts";

const target = { host: "workers-assets" as const, path: "data", manifest: "version.json" };

export default {
  source: fdl("https://data.queria.io/datasets/queria/company_resolver/", client, {
    version: process.env.SDB_FDL_VERSION,
  }),
  schema: "forward",
  indexes: {
    // 商号の本体から法人を引く。同じ商号の並びは市区町村、法人番号の順
    exact_names: {
      byName: exact("core", { order: ["local_government_code", "legal_entity_number"] }),
      byText: fullText("core", {
        match: "partial",
        document: "legal_entity_number",
        filterBy: "local_government_code",
        order: ["local_government_code", "legal_entity_number"],
        maxTerms: 8,
        unfilteredDfLimit: 10_000,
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
  },
  target,
  check: searchCheck(
    process.env.SDB_INITIAL_BUILD === "1"
      ? null
      : httpPublished(
          new URL(
            "/_sdb/",
            process.env.SDB_PUBLISHED_ORIGIN ?? "https://company-resolver.queria.io/",
          ),
          process.env.SDB_PUBLISHED_TOKEN ?? "",
          { ...target, pin: { bundled: true } },
        ),
  ),
} satisfies Config<{ name: string; address?: string | null }>;

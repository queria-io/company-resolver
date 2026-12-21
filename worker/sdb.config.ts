import { fileURLToPath } from "node:url";
import * as client from "@queria-io/fdl";
import { fdl, httpPublished, type BuildConfig } from "static-db-builder/build";
import { config } from "./src/search-spec.ts";

import { searchCheck } from "./scripts/check-search.ts";

const repository = "https://data.queria.io/datasets/queria/company_resolver/";

export default {
  source: fdl(repository, client, { version: process.env.SDB_FDL_VERSION }),
  schema: "forward",
  table: "exact_names",
  documents: "company_names",
  ...config,
  outDir: fileURLToPath(new URL("./public/", import.meta.url).href),

  check: searchCheck(
    process.env.SDB_INITIAL_BUILD === "1"
      ? null
      : httpPublished(
          new URL(
            "/_sdb/",
            process.env.SDB_PUBLISHED_ORIGIN ?? "https://company-resolver.queria.io/",
          ),
          process.env.SDB_PUBLISHED_TOKEN ?? "",
          config.destination,
        ),
  ),
} satisfies BuildConfig<{ name: string; address?: string | null }>;

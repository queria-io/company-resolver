import {
  exactThenText,
  integer,
  type Target,
  all,
  lookup,
  type InferRow,
  table,
  text,
  nullable,
} from "static-db-builder";
import { parquet, exact, fullText } from "static-db-builder/parquet";
import type { Query, Row } from "./forward";
import { limits } from "./search-limits";

const match = {
  key: (q: Query) => q.core,
  accept: (q: Query, row: Row) => q.on("former_name") || !row.former,
  order: ["local_government_code", "legal_entity_number"],
};
const companies = table({
  core: text(),
  local_government_code: nullable(text()),
  legal_entity_number: text(),
  legal_form: nullable(text()),
  name: text(),
  former: nullable(text()),
  town: nullable(integer()),
});
const candidates = fullText<Query, Row>(companies.core.name, {
  ...match,
  document: "legal_entity_number",
  filterBy: "local_government_code",
  regions: (q) => (q.on("city_search") ? q.cityCodes : new Set<string>()),
  tokenize: "bigram",
  nationalDfLimit: limits.nationalDfLimit,
  maxTerms: 8,
  projection: [
    "local_government_code",
    "legal_entity_number",
    "legal_form",
    "core",
    "name",
    "former",
    "town",
  ],
});
// 列指定の標準検索は部分一致。法人の候補検索では列の型だけを共有し、
// 語の選択と複数地域の条件には Query 版の設定を使う。
const typed = fullText(companies.core, {
  document: companies.legal_entity_number,
  filterBy: companies.local_government_code,
});
const searches = {
  byName: exact<Query, Row>(companies.core.name, match),
  byText: {
    ...candidates,
    tables(name: string) {
      const result = candidates.tables(name);
      const columns = typed.tables(name);
      for (const [key, table] of Object.entries(result)) {
        const declared = columns[key];
        if (table.by !== "key" || declared?.by !== "key" || !declared.logical)
          throw Error("Missing search schema " + key);
        table.logical = declared.logical;
      }
      return result;
    },
  },
};
export const indexes = { companies: parquet(companies, searches) };
export const searchNames = exactThenText(searches, {
  exact: "byName",
  text: "byText",
  prefetch: true,
});
export const destination: Target = {
  host: "workers-assets",
  path: "data",
  manifest: "version.json",
  pin: { bundled: true },
};

const densePrefixes = table({ prefix: text() });
const cities = table({
  local_government_code: text(),
  prefecture: text(),
  city_and_county: text(),
});
const publicBodies = table({
  legal_entity_number: text(),
  name: text(),
  core: text(),
  kind: text(),
  prefecture: nullable(text()),
  local_government_code: text(),
  // 市区町村名に都道府県名を付けた商号の本体（東京都千代田区など）。
  prefixed_core: nullable(text()),
});

export type City = InferRow<typeof cities>;
export type PublicBody = InferRow<typeof publicBodies>;

export const auxiliary = {
  autocomplete_dense_prefixes: all(densePrefixes, { order: [densePrefixes.prefix] }),
  autocomplete_top_candidates: lookup("prefix", { order: ["rank"] }),
  autocomplete_leaf_candidates: lookup("leaf", {
    order: ["length(key)", "kind = 'furigana'", "legal_entity_number"],
  }),
  cities: all(cities, { order: [cities.local_government_code] }),
  public_bodies: all(publicBodies, { order: [publicBodies.legal_entity_number], optional: true }),
};

export const config = { indexes, destination, auxiliary, queries: { searchNames } };

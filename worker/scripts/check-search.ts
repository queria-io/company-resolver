import type { SearchCheck } from "static-db-builder/build";
import type { Client } from "../src/assets.ts";
import type { City } from "../src/search-spec.ts";
type API = typeof import("../src/forward.ts");
type Prepared = { api: API; cities: City[] };
type Input = { name: string; address?: string | null };

export function searchCheck(
  reference: SearchCheck<Input>["reference"],
): SearchCheck<Input, Client, Prepared> {
  return {
    reference,
    inputs: [
      "latency-queries",
      "branches",
      "departments",
      "subsidiaries",
      "subsidiary-branches",
    ].map((group) => new URL("../bench/" + group + ".jsonl", import.meta.url)),
    async prepare(db) {
      // 市区町村と公的機関のキャッシュを版ごとに分ける。
      const api: API = await import(
        new URL(`../src/forward.ts?check=${crypto.randomUUID()}`, import.meta.url).href
      );
      await api.loadPublicBodies(db);
      return { api, cities: await api.loadCities(db) };
    },
    answer(db, q, { api, cities }) {
      return api.forward(db, cities, { name: q.name, address: q.address ?? undefined });
    },
  };
}

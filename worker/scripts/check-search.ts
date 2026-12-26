import assert from "node:assert/strict";

import type { Check, SearchCheck } from "static-db-builder/build";
import type { Client } from "../src/assets.ts";
import type { City } from "../src/forward.ts";
import { reverse } from "../src/reverse.ts";
type API = typeof import("../src/forward.ts");
type Prepared = { api: API; cities: City[] };
const TOYOTA = "1180301018771";
type Input = { name: string; address?: string | null };

export function searchCheck(
  compare: Pick<SearchCheck<Input>, "reference" | "maxChanged">,
): Check<Input, Client, Prepared> {
  return {
    compare: {
      ...compare,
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
    },
    // 比較する索引がないときも、中身のない索引を公開しない
    async expect(db) {
      const { forward, loadCities } = await import("../src/forward.ts");
      const { results } = await forward(db, await loadCities(db), { name: "トヨタ自動車株式会社" });
      assert.ok(results.some((r) => r.legal_entity_number === TOYOTA));
      assert.equal((await reverse(db, TOYOTA))?.legal_entity_number, TOYOTA);
    },
  };
}

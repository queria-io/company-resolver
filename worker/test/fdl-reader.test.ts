// FDL 0.51.0 and bcc0182. Each dataset contains rows 1, 2 and 3 with row 2 deleted.
// The old fixture has only the delete Parquet. The new one has only the Puffin vector.
import { expect, it } from "vitest";
import objects from "./fdl-objects.json";
import { modern } from "./modern";
import { type Store } from "../src/snapshot";
import { loadIndex } from "../src/source";
import { securities } from "../src/securities";
it.each(["old", "new", "modern"] as const)(
  "reads %s inventory and excludes the deleted row",
  async (kind) => {
    const fixture = new Map<string, Uint8Array>(
      Object.entries(objects[kind === "old" ? "old" : "new"]).map(([key, value]) => [
        key,
        Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
      ]),
    );
    const files = kind === "modern" ? await modern(fixture) : fixture;
    const store: Store = {
      text: async (key) => (files.has(key) ? new TextDecoder().decode(files.get(key)) : null),
      size: async (key) => files.get(key)?.length ?? null,
      range: async (key, offset, length) => {
        const bytes = files.get(key);
        if (!bytes) throw Error(key);
        return new Uint8Array(bytes.slice(offset, offset + length)).buffer;
      },
    };
    const index = await loadIndex(
      () => store,
      kind + "/",
      () => {},
    );
    const result = await securities(index, "US", "ABC");
    expect(result.map((r) => r.id)).toEqual(["1", "3"]);
  },
  20000,
);

import { hash, open } from "static-db-builder";
import type { Read } from "static-db-builder";
import type { AssetLog } from "./assets";

type Kind = "single" | "batch";
export type Plan = {
  revision: string;
  candidate: string;
  tables: Record<string, { buckets: number; large: Record<string, number>; sizes: number[] }>;
};
const empty = () => ({ count: 0, bytes: 0, reads: 0, estimatedBytes: 0, estimatedReads: 0 });
export type Summary = ReturnType<typeof empty> & {
  kind: Kind;
  revision: string;
  candidate: string;
};

// No per-request output. Only numeric totals survive the request, scoped to
// this isolate, build pair and endpoint. Discard a partial window on shutdown.
export function createProbe(plan: Plan, emit: (value: Summary) => void) {
  if (![plan.revision, plan.candidate].every((r) => /^[a-f0-9]{64}$/.test(r)))
    throw Error("invalid revision");
  for (const name of [
    "exact_names_byName",
    "exact_names_byText_terms",
    "exact_names_byText_rare",
  ]) {
    const table = plan.tables[name];
    if (
      !table ||
      !Number.isSafeInteger(table.buckets) ||
      table.buckets < 1 ||
      !Array.isArray(table.sizes) ||
      table.sizes.length < table.buckets ||
      table.sizes.some((n) => n !== null && (!Number.isSafeInteger(n) || n < 0)) ||
      Object.values(table.large).some(
        (n) => !Number.isSafeInteger(n) || n < table.buckets || !table.sizes[n],
      )
    )
      throw Error("invalid size table");
  }
  const totals = { single: empty(), batch: empty() };
  return {
    revision: plan.revision,
    start(log: AssetLog, kind: Kind) {
      const measured = (log.measured = { reads: 0, bytes: 0 });
      const kept = new Set<string>();
      let bytes = 0,
        reads = 0,
        valid = true,
        done = false;
      function count(
        load: Read,
        name: string,
        keys: readonly string[],
        filtered?: Record<string, number>,
      ) {
        if (!valid) return;
        const table = plan.tables[name];
        if (!table) {
          valid = false;
          return;
        }
        const seen = load.uncached ? new Set<string>() : kept;
        for (const key of keys) {
          // Unchanged region files already contribute their measured cost.
          if (typeof filtered?.[key] === "number") continue;
          const special = table.large[key];
          const part = typeof special === "number" ? special : hash(key, table.buckets);
          const id = name + "/" + part;
          if (seen.has(id)) continue;
          seen.add(id);
          const size = table.sizes[part];
          // A missing hash bucket has the same zero cost as a missing asset.
          if (size) {
            bytes += size;
            reads++;
          }
        }
      }

      const reader: typeof open = (...args) => {
        const index = open(...args);
        if (!("revision" in args[0]) || args[0].revision !== plan.revision) {
          valid = false;
          return index;
        }
        return {
          ...index,
          get<T>(load: Read, name: string, key: string, filters?: ReadonlySet<string>) {
            count(load, name, [key], args[0].filtered?.[name]);
            return index.get<T>(load, name, key, filters);
          },
          getMany<T>(
            load: Read,
            name: string,
            keys: readonly string[],
            filters?: ReadonlySet<string>,
          ) {
            count(load, name, keys, args[0].filtered?.[name]);
            return index.getMany<T>(load, name, keys, filters);
          },
        };
      };
      return {
        reader,
        finish(sink = emit) {
          if (!valid || done) return;
          done = true;
          const summary = totals[kind];
          summary.count++;
          summary.bytes += log.bytes;
          summary.reads += log.reads;
          summary.estimatedBytes += log.bytes - measured.bytes + bytes;
          summary.estimatedReads += log.reads - measured.reads + reads;
          if (summary.count === 20) {
            totals[kind] = empty();
            try {
              sink({ ...summary, kind, revision: plan.revision, candidate: plan.candidate });
            } catch {
              /* Metrics must not block a search. */
            }
          }
        },
      };
    },
  };
}

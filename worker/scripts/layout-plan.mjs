// Compare two builds of the same input and search rules. Only the three
// whole-file hash tables may change. Never include a request in the plan.
import { isDeepStrictEqual } from "node:util";
import { scan } from "static-db-builder/audit";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const [base, candidate] = process.argv.slice(2);
const manifest = (dir) => JSON.parse(readFileSync(join(dir, "version.json"), "utf8"));
const a = manifest(base),
  b = manifest(candidate);
if (
  !a.version ||
  a.version !== b.version ||
  ![a, b].every(
    (m) =>
      m.sdb === 5 &&
      Object.keys(m.engines).join() === "parquet" &&
      /^[a-f0-9]{64}$/.test(m.revision) &&
      !m.engines.parquet.metadata.ranges,
  ) ||
  !isDeepStrictEqual(a.engines.parquet.metadata.filtered, b.engines.parquet.metadata.filtered)
)
  throw Error("Expected whole-file indexes of the same source version");
const names = ["exact_names_byName", "exact_names_byText_terms", "exact_names_byText_rare"];
const plan = { revision: a.revision, candidate: b.revision, tables: {} };
// Recompute SDB's revision so a missing shard cannot be mistaken for an empty bucket.
function inventory(dir, { revision, created_at, bytes: _bytes, files: _files, ...manifest }) {
  const sizes = new Map();
  const audit = scan(dir, "version.json", (path, data) => {
    sizes.set(path, data.length);
    return null;
  });
  const digest = createHash("sha256").update(JSON.stringify({ manifest, created_at }));
  for (const path of [...audit.inventory.keys()].sort())
    digest.update(path + "\0" + audit.inventory.get(path));
  if (digest.digest("hex") !== revision) throw Error("Index revision mismatch");
  return { hashes: audit.inventory, sizes };
}
const left = inventory(base, a),
  right = inventory(candidate, b);
for (const path of new Set([...left.hashes.keys(), ...right.hashes.keys()])) {
  if (!names.includes(path.split("/")[1]) && left.hashes.get(path) !== right.hashes.get(path))
    throw Error("Unchanged tables must match");
}
const [before, after] = [a, b].map((m) => m.engines.parquet.metadata);
for (const name of new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])) {
  const x = before.tables[name],
    y = after.tables[name];
  if (!x || !y || JSON.stringify(before.columns[name]) !== JSON.stringify(after.columns[name]))
    throw Error("Column mismatch");
  if (!names.includes(name)) {
    if (!isDeepStrictEqual(x, y)) throw Error("Unchanged tables must match");
    continue;
  }
  if (
    x.kind !== "hash" ||
    y.kind !== "hash" ||
    x.key !== y.key ||
    x.filterBy !== y.filterBy ||
    x.hash !== `bucket[${x.buckets}]` ||
    y.hash !== `bucket[${y.buckets}]` ||
    x.path !== "data/parquet/" + name ||
    x.path !== y.path
  )
    throw Error("Unsupported table");
  const sizes = Array(y.buckets).fill(0);
  for (const [path, bytes] of right.sizes) {
    const prefix = `parquet/${name}/`;
    if (!path.startsWith(prefix)) continue;
    const f = path.slice(prefix.length);
    if (!/^\d+\.parquet$/.test(f)) throw Error("Unexpected shard");
    sizes[parseInt(f, 10)] = bytes;
  }
  const large = after.large?.[name] ?? {};
  for (const n of Object.values(large)) if (!sizes[n]) throw Error("Missing dedicated file");
  plan.tables[name] = { buckets: y.buckets, large, sizes };
}
if (!names.every((name) => plan.tables[name])) throw Error("Missing search table");
console.log(JSON.stringify(plan));

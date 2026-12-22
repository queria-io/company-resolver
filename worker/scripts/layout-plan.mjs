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
  !isDeepStrictEqual(a.filtered, b.filtered) ||
  a.version !== b.version ||
  ![a, b].every((m) => [1, 3].includes(m.sdb) && /^[a-f0-9]{64}$/.test(m.revision) && !m.ranges)
)
  throw Error("Expected whole-file indexes of the same source version");
const names = ["exact_names_byName", "exact_names_byText_terms", "exact_names_byText_rare"];
const plan = { revision: a.revision, candidate: b.revision, tables: {} };
// Recompute SDB's revision so a missing shard cannot be mistaken for an empty bucket.
function inventory(
  dir,
  { revision, columns, created_at, bytes: _bytes, files: _files, ...manifest },
) {
  const sizes = new Map();
  const audit = scan(dir, "version.json", (_, path, data) => sizes.set(path, data.length));
  const digest = createHash("sha256").update(JSON.stringify({ manifest, columns, created_at }));
  for (const path of [...audit.inventory.keys()].sort())
    digest.update(path + "\0" + audit.inventory.get(path));
  if (digest.digest("hex") !== revision) throw Error("Index revision mismatch");
  return { hashes: audit.inventory, sizes };
}
const left = inventory(base, a),
  right = inventory(candidate, b);
for (const path of new Set([...left.hashes.keys(), ...right.hashes.keys()])) {
  if (!names.includes(path.split("/")[0]) && left.hashes.get(path) !== right.hashes.get(path))
    throw Error("Unchanged tables must match");
}
for (const name of new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])) {
  const x = a.tables[name],
    y = b.tables[name];
  if (!x || !y || JSON.stringify(a.columns[name]) !== JSON.stringify(b.columns[name]))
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
    x.path !== "data/" + name ||
    x.path !== y.path
  )
    throw Error("Unsupported table");
  const sizes = Array(y.buckets).fill(0);
  for (const [path, bytes] of right.sizes) {
    if (!path.startsWith(name + "/")) continue;
    const f = path.slice(name.length + 1);
    if (!/^\d+\.parquet$/.test(f)) throw Error("Unexpected shard");
    sizes[parseInt(f, 10)] = bytes;
  }
  const large = b.large?.[name] ?? {};
  for (const n of Object.values(large)) if (!sizes[n]) throw Error("Missing dedicated file");
  plan.tables[name] = { buckets: y.buckets, large, sizes };
}
if (!names.every((name) => plan.tables[name])) throw Error("Missing search table");
console.log(JSON.stringify(plan));

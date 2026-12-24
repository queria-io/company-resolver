// Run each mode in a fresh process. Only replay the bundled benchmark.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { searchCheck } from "./check-search.ts";
import { loadIndex, layoutOf, database } from "../src/assets.ts";
import { forwardMany, forward, loadCities } from "../src/forward.ts";
import { createProbe } from "../src/layout-probe.ts";

const [root, auxDir, plan, mode = "single"] = process.argv.slice(2);
if (!plan || !["single", "batch", "duplicate"].includes(mode))
  throw Error("Expected dataDir auxDir plan.json|- [single|batch|duplicate]");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const manifest = json(join(root, "version.json"));
const layout = layoutOf(manifest);
const aux = ["cities_all", "public_bodies_all"];
for (const name of aux) {
  layout.tables[name] ??= { kind: "plain", path: "data/parquet/" + name };
}
const data = Buffer.from(JSON.stringify(manifest));
const files = async (path) => {
  const part = path.slice(5);
  const table = aux.find((k) => part === `parquet/${k}.parquet`);
  const file = table ? join(auxDir, table + ".parquet") : join(root, part);
  try {
    return new Uint8Array(part === "version.json" ? data : await readFile(file)).buffer;
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};
const inputs = searchCheck(null).inputs.flatMap((file) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s)),
);
const windows = [];
const probe = plan === "-" ? null : createProbe(json(plan), (v) => windows.push(v));
const single = mode === "single";
const groups = Array.from({ length: single ? inputs.length : 20 }, () => []);
for (const q of inputs) {
  q.address ??= undefined;
}
let offset = 0;
const times = [];
let reads = 0,
  bytes = 0;
const start = process.cpuUsage();
for (const [i, group] of groups.entries()) {
  const count = Math.ceil((inputs.length - offset) / (groups.length - i));
  group.push(...inputs.slice(offset, offset + count));
  offset += count;
  if (mode === "duplicate") group.push(group[0]);
  const log = { reads: 0, bytes: 0 };
  const t = performance.now();
  const release = await loadIndex(files);
  const active = probe?.start(log, single ? "single" : "batch", release.revision);
  const read = await database(files, log, release, active?.reader);
  const cities = await loadCities(read);
  if (single) await forward(read, cities, group[0]);
  else await forwardMany(read, cities, group);
  active?.finish();
  times.push(performance.now() - t);
  reads += log.reads;
  bytes += log.bytes;
}
const cpu = process.cpuUsage(start);
if (probe && windows.length !== Math.floor(groups.length / 20))
  throw Error("Missing measurement window");
const first = times[0];
times.sort((a, b) => a - b);
const p = (f) => times[Math.ceil(f * times.length) - 1];
console.log(
  JSON.stringify({
    first,
    p50: p(0.5),
    p95: p(0.95),
    cpuMs: (cpu.user + cpu.system) / 1000,
    reads,
    bytes,
    windows,
  }),
);

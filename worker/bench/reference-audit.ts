import { DuckDBConnection } from "@duckdb/node-api";
import { loadLocalCities, localFiles, readQueries } from "./evaluate";
import { auditReference, type RecordAtDate } from "./reference";

const [input, exact, closed, history, root = "public"] = process.argv.slice(2);
if (!history)
  throw new Error("Expected queries.jsonl exact.parquet closed.parquet history.jsonl [public]");
const queries = readQueries(input);
const cities = await loadLocalCities(localFiles(root));
const byId = new Map<string, RecordAtDate[]>();
const counts = new Map<string, number>();
for (const { truth } of queries) counts.set(truth, (counts.get(truth) ?? 0) + 1);

const db = await DuckDBConnection.create();
try {
  const result = await db.runAndReadAll(
    `WITH ids AS (SELECT unnest(from_json(?, '["VARCHAR"]')) AS legal_entity_number),
     records AS (
        SELECT legal_entity_number, name, local_government_code, 'current' AS kind
        FROM read_parquet(?) WHERE former IS NULL
        UNION ALL
        SELECT legal_entity_number, name, local_government_code, 'closed' FROM read_parquet(?)
        UNION ALL
        SELECT legal_entity_number, name, local_government_code, 'history'
        FROM read_json(?, columns={legal_entity_number:'VARCHAR',name:'VARCHAR',local_government_code:'VARCHAR'})
     )
     SELECT legal_entity_number,name,local_government_code,kind FROM records SEMI JOIN ids USING (legal_entity_number)`,
    [JSON.stringify([...counts.keys()]), exact, closed, history],
  );
  for (const [id, name, code, source] of result.getRows()) {
    if (
      typeof id !== "string" ||
      typeof name !== "string" ||
      !(code === null || typeof code === "string") ||
      !(source === "current" || source === "history" || source === "closed")
    )
      throw new Error("Invalid registry row");
    const rows = byId.get(id) ?? [];
    rows.push({ name, code, source });
    byId.set(id, rows);
  }
} finally {
  db.closeSync();
}

const totals = new Map<string, number>();
for (const [i, q] of queries.entries()) {
  const flags = auditReference(q, byId.get(q.truth) ?? [], cities);
  if ((counts.get(q.truth) ?? 0) > 1) flags.push("duplicate");
  for (const flag of flags) totals.set(flag, (totals.get(flag) ?? 0) + 1);
  console.log(JSON.stringify({ row: i + 1, flags }));
}
console.error(JSON.stringify({ rows: queries.length, counts: Object.fromEntries(totals) }));

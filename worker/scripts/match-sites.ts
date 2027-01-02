import { readFileSync } from "node:fs";
import { once } from "node:events";
import { DuckDBConnection } from "@duckdb/node-api";
import { database, loadIndex } from "../src/assets";
import { localFiles, loadLocalCities } from "../bench/evaluate";
import { forward } from "../src/forward";
import { matchSite, observation, operatorIndex, siteInput } from "../src/site-operator";

const [path, queryPath, root = "public", cutoff] = process.argv.slice(2);
if (!path || !queryPath)
  throw new Error("Expected operators.parquet sites.jsonl [public] [YYYY-MM-DD]");
const inputs = readFileSync(queryPath, "utf8")
  .trim()
  .split("\n")
  .map((line, i) => {
    try {
      return siteInput.parse(JSON.parse(line));
    } catch {
      throw new Error("Invalid input on line " + (i + 1));
    }
  });
const db = await DuckDBConnection.create();
async function readLedger() {
  const result = await db.runAndReadAll(
    "SELECT service_code,establishment_number, observed_on::VARCHAR, name,address, legal_entity_number, corporate_name, source_url,source_sha256 " +
      "FROM read_parquet(?) WHERE observed_on <= ?::DATE AND service_code IN (SELECT unnest(from_json(?, '[\"VARCHAR\"]')))",
    [
      path,
      cutoff ?? inputs.reduce((day, q) => (day > q.as_of ? day : q.as_of), ""),
      JSON.stringify([...new Set(inputs.map((i) => i.service_code))]),
    ],
  );
  return operatorIndex(
    result
      .getRows()
      .map(
        ([
          service_code,
          establishment_number,
          observed_on,
          name,
          address,
          legal_entity_number,
          corporate_name,
          source_url,
          source_sha256,
        ]) =>
          observation.parse({
            service_code,
            establishment_number,
            observed_on,
            name,
            address,
            legal_entity_number,
            corporate_name,
            source_url,
            source_sha256,
          }),
      ),
  );
}
const lookup = await readLedger().finally(() => db.closeSync());
const files = localFiles(root);
const manifest = await loadIndex(files);
const cities = await loadLocalCities(files);
for (const [index, q] of inputs.entries()) {
  const client = await database(files, { reads: 0, bytes: 0 }, manifest);
  const result = await matchSite(q, lookup, (input) => forward(client, cities, input));
  const line = JSON.stringify({
    row: index + 1,
    as_of: q.as_of,
    service_code: q.service_code,
    establishment_number: q.establishment_number,
    version: manifest.sourceVersion,
    ...result,
  });
  if (!process.stdout.write(line + "\n")) await once(process.stdout, "drain");
}

import { readFileSync } from "node:fs";
import { once } from "node:events";
import { DuckDBConnection } from "@duckdb/node-api";
import { database, loadIndex } from "../src/assets";
import { localFiles, loadLocalCities } from "../bench/evaluate";
import { forward } from "../src/forward";
import {
  matchSite,
  osakaObservation,
  municipalRecord,
  noticeRecord,
  observation,
  operatorIndex,
  siteInput,
} from "../src/site-operator";

const [path, queryPath, root = "public", cutoff, osaka, notices] = process.argv.slice(2);
if (!path || !queryPath)
  throw new Error(
    "Expected operators.parquet sites.jsonl [public] [YYYY-MM-DD] [municipal.jsonl] [notices.jsonl]",
  );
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
  const until = cutoff ?? inputs.reduce((day, q) => (day > q.as_of ? day : q.as_of), "");
  const dates = await db.runAndReadAll(
    "SELECT DISTINCT service_code,observed_on::VARCHAR FROM read_parquet(?) WHERE observed_on <= ?::DATE",
    [path, until],
  );
  const calendar: Record<string, string[]> = {};
  for (const [code, date] of dates.getRows()) (calendar[String(code)] ??= []).push(String(date));
  const local =
    osaka && osaka !== "-"
      ? readFileSync(osaka, "utf8")
          .trim()
          .split("\n")
          .map((line) => {
            const row = JSON.parse(line);
            return row.published_on
              ? municipalRecord.parse(row)
              : { ...osakaObservation.parse(row), published_on: "2026-03-30" };
          })
          .filter((r) => r.published_on <= until)
      : [];
  const result = await db.runAndReadAll(
    "SELECT service_code,establishment_number, observed_on::VARCHAR, name,address, legal_entity_number, corporate_name, source_url,source_sha256 " +
      "FROM read_parquet(?) WHERE observed_on <= ?::DATE AND establishment_number IN (SELECT unnest(from_json(?, '[\"VARCHAR\"]')))",
    [path, until, JSON.stringify([...new Set(inputs.map((i) => i.establishment_number))])],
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
    calendar,
    local,
    notices
      ? readFileSync(notices, "utf8")
          .trim()
          .split("\n")
          .map((line) => noticeRecord.parse(JSON.parse(line)))
          .filter((r) => r.published_on <= until)
      : [],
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

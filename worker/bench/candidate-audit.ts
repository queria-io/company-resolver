// pnpm tsx bench/candidate-audit.ts queries.jsonl [public]
// 不一致だけ候補数を広げる。商号・所在地・番号や個別の結果は出力しない。
import { join } from "node:path";
import { database, loadIndex } from "../src/assets";
import { forwardMany, type Rule, type QueryKind } from "../src/forward";
import { validateSample } from "./acceptance";
import { loadLocalCities, localFiles, readQueries } from "./evaluate";

const queries = readQueries(process.argv[2]);
validateSample(queries);
const files = localFiles(process.argv[3] ?? join(import.meta.dirname, "../public"));
const cities = await loadLocalCities(files);
const { sourceVersion, revision } = await loadIndex(files);
const counts = {
  correct: 0,
  review: 0,
  withinFive: 0,
  withinTwenty: 0,
  onlyWithoutEarlyExit: 0,
  missingExact: 0,
  missingText: 0,
};
for (const q of queries) {
  const client = await database(files, { reads: 0, bytes: 0 });
  const lookup = async (limit: number, off: ReadonlySet<Rule> = new Set()) => {
    let by: QueryKind["by"] | undefined;
    const [answer] = await forwardMany(
      client,
      cities,
      [{ name: q.name, address: q.address ?? undefined, address_kind: q.address_kind, limit }],
      off,
      (k) => {
        by = k.by;
      },
    );
    const rank = answer.results.findIndex((row) => row.legal_entity_number === q.truth);
    return { by, rank, status: answer.status };
  };
  const first = await lookup(5);
  if (first.status !== "matched") counts.review++;
  else if (first.rank === 0) counts.correct++;
  else if (first.rank > 0) counts.withinFive++;
  else if ((await lookup(20)).rank >= 0) counts.withinTwenty++;
  else if (first.by === "text") counts.missingText++;
  else if ((await lookup(20, new Set(["exact_first"]))).rank >= 0) counts.onlyWithoutEarlyExit++;
  else counts.missingExact++;
}
console.log(JSON.stringify({ sourceVersion, revision, n: queries.length, ...counts }));

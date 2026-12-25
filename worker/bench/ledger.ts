// 台帳の更新の前と後の索引で同じ入力を照合し、答えがどう変わるかを変化の種類ごとに数える
//
// usage: pnpm tsx bench/ledger.ts <ledger.jsonl> <更新前の public/> <更新後の public/>
//   ledger.jsonl: bench/make-ledger-queries.py で作る
//   索引は SDB_FDL_VERSION にデータセットのバージョンを指定した pnpm build:data で作る。どちらも同じ SDB の版で作る
import { loadManifest } from "static-db-builder/client";

import { database } from "../src/assets";
import { type Answer, forward, loadCities } from "../src/forward";
import { search } from "../src/sdb.generated";
import { localFiles, type Query, readQueries } from "./evaluate";

type LedgerQuery = Omit<Query, "truth"> & { change: string; before: string; truth: string | null };

const [path, beforeRoot, afterRoot] = process.argv.slice(2);
const queries: LedgerQuery[] = readQueries(path).map((q) => ({ change: "", before: "", ...q }));

const answers = async (root: string, qs: readonly LedgerQuery[]): Promise<Answer[]> => {
  const files = localFiles(root);
  // 目録を渡す (渡さないと、先に開いた索引の目録が 2 つ目の索引にも使われる)
  const manifest = await loadManifest(search.destination, files);
  const read = await database(files, { reads: 0, bytes: 0 }, manifest);
  const cities = await loadCities(read);
  const out: Answer[] = [];
  for (const { name, address } of qs)
    out.push(await forward(read, cities, { name, address: address ?? undefined }));
  return out;
};

const old = await answers(beforeRoot, queries);
// 更新前に正しく 1 件に照合できた入力だけで、更新後の答えを比べる
const kept = queries.filter(
  (q, i) => old[i].status === "matched" && old[i].results[0].legal_entity_number === q.before,
);
const now = await answers(afterRoot, kept);

const outcome = (q: LedgerQuery, { status, results }: Answer): string => {
  if (status !== "matched") return status;
  if (results[0].legal_entity_number === q.truth) return "matched_truth";
  return results[0].evidence.town === "mismatch" ? "matched_other_town" : "matched_other";
};
const outcomes = kept.map((q, i) => outcome(q, now[i]));
const OUTCOMES = [
  "matched_truth",
  "matched_other",
  "matched_other_town",
  "ambiguous",
  "candidates",
  "not_found",
];

console.log(
  `| change | queries | matched before | ${OUTCOMES.join(" | ")} | truth in top 5 | closed first |`,
);
console.log(`|${"---|".repeat(OUTCOMES.length + 5)}`);
for (const change of new Set(queries.map((q) => q.change))) {
  const at = kept.flatMap((q, i) => (q.change === change ? [i] : []));
  const top5 = at.filter((i) =>
    now[i].results.some((r) => r.legal_entity_number === kept[i].truth),
  ).length;
  // 更新前に照合した法人を、閉鎖した法人として候補の 1 位に返した入力
  const closedFirst = at.filter((i) => {
    const top = now[i].results[0];
    return top?.status === "closed" && top.legal_entity_number === kept[i].before;
  }).length;
  const counts = OUTCOMES.map((o) => at.filter((i) => outcomes[i] === o).length);
  const total = queries.filter((q) => q.change === change).length;
  console.log(`| ${[change, total, at.length, ...counts, top5, closedFirst].join(" | ")} |`);
}

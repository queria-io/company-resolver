import { type IndexEnv } from "./assets";
import { siteInput, matchSite } from "./site-operator";
import { operatorCalendar, siteLookup } from "./operator-assets";
import { type Answer, type Input } from "./forward";
import { csvLine } from "./csv";

export const SITE_COLUMNS = [
  "status",
  "candidate_legal_entity_number",
  "operator_reason",
  "observed_on",
  "next_check_on",
  "name_candidate_legal_entity_number",
  "conflict",
  "operator_version",
  "source_url",
  "source_sha256",
  "supporting_service_code",
  "owner_basis",
  "notice_action",
  "effective_on",
  "published_on",
];
export const emptySite = (status: string) =>
  SITE_COLUMNS.map((c) => (c === "status" ? status : null));
export const validSiteHeader = (header: string[], name: string, address: string) => {
  const required = [name, address, "as_of", "establishment_number", "service_code"];
  return (
    new Set(required).size === 5 &&
    required.every((c) => c && header.includes(c)) &&
    new Set(header).size === header.length &&
    !SITE_COLUMNS.some((c) => header.includes(c))
  );
};
export async function siteLines(
  env: IndexEnv,
  job: { header: string[]; name_column: string; address_column: string | null },
  version: string,
  rows: string[][],
  search: (inputs: Input[]) => Promise<Answer[]>,
) {
  const inputs = rows.map((row) => {
    const get = (key: string) => row[job.header.indexOf(key)];
    const parsed = siteInput.safeParse({
      name: get(job.name_column),
      address: get(job.address_column ?? "address"),
      service_code: get("service_code"),
      as_of: get("as_of"),
      establishment_number: get("establishment_number"),
    });
    return parsed.success && row.length === job.header.length ? parsed.data : null;
  });
  const valid = inputs.flatMap((q) => (q ? [q] : []));
  const calendar = await operatorCalendar(env);
  if (calendar.version !== version) throw Error("operator version changed");
  const lookup = await siteLookup(env, calendar, valid);
  const answers = await search(
    valid.map(({ name, address }) => ({ name, address, address_kind: "site", limit: 5 })),
  );
  let n = 0;
  return Promise.all(
    inputs.map(async (q, i) => {
      const original = job.header.map((_, j) => rows[i][j] ?? "");
      if (!q) return csvLine([...original, ...emptySite("invalid")]);
      const names = answers[n++];
      const result = await matchSite(q, lookup, async () => names);
      const r = result.relation;
      return csvLine([
        ...original,
        result.status,
        result.candidates[0] ?? null,
        r.reason,
        "observed_on" in r ? r.observed_on : null,
        "next_check_on" in r ? r.next_check_on : null,
        names.results[0]?.legal_entity_number ?? null,
        String(result.conflict),
        version,
        "source_url" in r ? r.source_url : null,
        "source_sha256" in r ? r.source_sha256 : null,
        r.reason === "related_service" ? r.supporting_service_code : null,
        r.reason === "municipal" ? (r.owner_basis ?? null) : null,
        r.reason === "notice_review" ? r.notice_action : null,
        r.reason === "notice_review" ? r.effective_on : null,
        "published_on" in r ? (r.published_on ?? null) : null,
      ]);
    }),
  );
}

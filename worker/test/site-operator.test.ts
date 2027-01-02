import { it, expect } from "vitest";
import {
  matchSite,
  operatorIndex,
  siteInput,
  observation,
  type Observation,
} from "../src/site-operator";
import type { Answer } from "../src/forward";
const q = siteInput.parse({
  establishment_number: "0123456789",
  service_code: "65",
  name: "○○事業所",
  address: "○○市",
  as_of: "2026-09-30",
  truth: "never-use",
});
const row: Observation = {
  ...q,
  legal_entity_number: "9000000000000",
  corporate_name: "○○法人",
  observed_on: "2026-03-31",
  source_url: "https://example.org/data",
  source_sha256: "a".repeat(64),
};
const old = { ...row, observed_on: "2025-09-30" };
const next = { ...row, observed_on: q.as_of, legal_entity_number: "8000000000001" };
const names: Answer = {
  status: "matched",
  same_name_count: 1,
  results: [
    {
      name: "○○",
      legal_entity_number: "8000000000001",
      status: "active",
      close_date: null,
      successor_legal_entity_number: null,
      local_government_code: null,
      prefecture: null,
      city: null,
      evidence: { name: "exact", legal_form: "missing", city: "missing", town: "missing" },
    },
  ],
};
it("keeps codes as strings, including letters and leading zeroes, and drops the label", () => {
  expect(q).not.toHaveProperty("truth");
  expect(siteInput.parse({ ...q, establishment_number: "01A3456789" }).establishment_number).toBe(
    "01A3456789",
  );
  expect(siteInput.safeParse({ ...q, establishment_number: 1234567890 }).success).toBe(false);
  expect(siteInput.safeParse({ ...q, as_of: "2026-02-29" }).success).toBe(false);
  expect(observation.safeParse({ ...row, observed_on: "2026-03-01" }).success).toBe(false);
});
it("never uses future releases, including a change on the day after the query", () => {
  const lookup = operatorIndex([next, old, row]);
  expect(lookup({ ...q, as_of: "2025-09-29" }).reason).toBe("no_snapshot");
  expect(lookup({ ...q, as_of: "2026-09-29" })).toMatchObject({
    reason: "prior",
    observed_dates: [row.observed_on, old.observed_on],
    legal_entity_number: row.legal_entity_number,
  });
  expect(lookup(q)).toMatchObject({
    reason: "observed",
    observed_dates: [q.as_of],
    legal_entity_number: next.legal_entity_number,
  });
  expect(lookup({ ...q, as_of: "2027-04-01" }).reason).toBe("stale");
});
it("does not bridge a gap or fall back past a missing or invalid row", () => {
  expect(
    operatorIndex([old, { ...next, legal_entity_number: old.legal_entity_number }])(q),
  ).toMatchObject({ observed_dates: [q.as_of] });
  expect(operatorIndex([old, { ...row, establishment_number: "0111111111" }])(q).reason).toBe(
    "missing_site",
  );
  expect(operatorIndex([old, { ...row, service_code: "63" }])(q).reason).toBe("stale");
  for (const id of [null, "1000000000000"]) {
    expect(operatorIndex([old, { ...row, legal_entity_number: id }])(q).reason).toBe(
      "invalid_number",
    );
  }
});
it("rejects competing operators, changed site identity and a mix of valid and unknown numbers", () => {
  for (const id of [next.legal_entity_number, null]) {
    expect(operatorIndex([row, { ...row, legal_entity_number: id }])(q).reason).toBe(
      "unresolved_rows",
    );
  }
  expect(operatorIndex([row])({ ...q, name: "別施設", address: "□□市" }).reason).toBe(
    "identity_conflict",
  );
  expect(operatorIndex([row, row])({ ...q, name: "別施設" }).reason).toBe("prior");
});
it("preserves conflicting name evidence and never confirms a relationship", async () => {
  const result = await matchSite(q, operatorIndex([row]), async (input) => {
    expect(input).toEqual({ name: q.name, address: q.address, address_kind: "site", limit: 5 });
    return names;
  });
  expect(result).toMatchObject({
    status: "candidates",
    conflict: true,
    candidates: [row.legal_entity_number, next.legal_entity_number],
    name_search: names,
  });
  expect((await matchSite(q, operatorIndex([next]), async () => names)).candidates).toEqual([
    next.legal_entity_number,
  ]);
  expect(
    (
      await matchSite(q, operatorIndex([]), async () => ({
        ...names,
        results: [],
        status: "not_found",
      }))
    ).status,
  ).toBe("not_found");
});

it("only considers Osaka after publication and before replacement, with matching site and name", async () => {
  const query = {
    ...q,
    service_code: "110",
    establishment_number: "2712345678",
    as_of: "2026-06-30",
  };
  const local = { ...row, ...query, observed_on: "2026-03-01" };
  const calendar = { "110": ["2025-12-31", "2026-06-30"] };
  const search = operatorIndex([], calendar, [local]);
  expect(search(query).reason).toBe("missing_site");
  const prior = operatorIndex([], { "110": ["2025-12-31"] }, [local]);
  expect(prior({ ...query, as_of: "2026-03-29" }).reason).toBe("missing_site");
  expect(prior({ ...query, name: "別の事業所" }).reason).toBe("missing_site");
  expect(prior({ ...query, as_of: "2026-07-01" }).reason).toBe("stale");
  const result = await matchSite(query, prior, async () => names);
  expect(result).toMatchObject({
    status: "candidates",
    conflict: true,
    relation: { reason: "municipal", observed_on: "2026-03-01" },
  });
  expect(result.attribution.join(" ")).toContain("大阪府");
  const other = {
    ...local,
    service_code: "130",
    observed_on: "2025-12-31",
    legal_entity_number: next.legal_entity_number,
  };
  expect(operatorIndex([other], { "110": ["2025-12-31"] }, [local])(query).reason).toBe(
    "missing_site",
  );
  expect(operatorIndex([{ ...other, service_code: "110" }], {}, [local])(query).reason).toBe(
    "prior",
  );
});

it("requires consistent same-period evidence from the same system for related services", () => {
  const calendar = { "65": [row.observed_on] };
  const peer = { ...row, service_code: "63" };
  const search = operatorIndex([peer], calendar);
  expect(search(q)).toMatchObject({ reason: "related_service", supporting_service_code: "63" });
  expect(search({ ...q, service_code: "43" }).reason).toBe("related_service");
  expect(search({ ...q, service_code: "99" }).reason).toBe("no_snapshot");
  expect(search({ ...q, name: "別施設", address: "別の市" }).reason).toBe("missing_site");
  for (const alt of [
    { ...peer, service_code: "110" },
    { ...peer, observed_on: old.observed_on },
    { ...peer, observed_on: next.observed_on },
  ]) {
    expect(operatorIndex([alt], calendar)(q).reason).toBe("missing_site");
  }
  for (const id of [null, next.legal_entity_number])
    expect(
      operatorIndex([peer, { ...peer, service_code: "52", legal_entity_number: id }], calendar)(q)
        .reason,
    ).toBe("missing_site");
  expect(operatorIndex([peer, { ...row, legal_entity_number: null }])(q).reason).toBe(
    "related_service",
  );
  expect(operatorIndex([peer, { ...row, name: "別", address: "別" }])(q).reason).toBe(
    "identity_conflict",
  );
});

it("honours both notice dates, keeps only name results and never infers an operator from reopening", async () => {
  const fact = {
    ...q,
    action: "closed" as const,
    effective_on: "2026-05-01",
    published_on: "2026-04-01",
    source_url: row.source_url,
    source_sha256: row.source_sha256,
    attribution: "市公報",
  };
  const index = operatorIndex([row], {}, [], [fact]);
  expect(index({ ...q, as_of: "2026-04-30" }).reason).toBe("prior");
  const result = await matchSite(q, index, async () => names);
  expect(result.candidates).toEqual([next.legal_entity_number]);
  expect(result.relation).toMatchObject({
    reason: "notice_review",
    notice_action: "closed",
    effective_on: fact.effective_on,
  });
  expect(result.relation).not.toHaveProperty("legal_entity_number");
  expect(result.attribution).toContain("市公報");
  const resumed = {
    ...fact,
    action: "resumed" as const,
    published_on: "2026-07-01",
    effective_on: "2026-06-01",
  };
  const reopen = operatorIndex([row, next], {}, [], [fact, resumed]);
  expect(reopen({ ...q, as_of: "2026-06-30" })).toMatchObject({ notice_action: "closed" });
  expect(reopen({ ...q, as_of: "2026-07-01" })).toMatchObject({ notice_action: "resumed" });
  expect(reopen(q).reason).toBe("observed");
  expect(operatorIndex([row], {}, [], [fact, { ...fact, action: "designated" }])(q)).toMatchObject({
    notice_action: "conflict",
  });
  expect(operatorIndex([row], {}, [], [{ ...fact, service_code: "63" }])(q).reason).toBe("prior");
});

it("selects the latest eligible local listing and stops on conflicting reports", () => {
  const query = { ...q, service_code: "110", as_of: "2026-12-20" };
  const earlier = {
    ...row,
    service_code: "110",
    observed_on: "2026-10-01",
    published_on: "2026-10-15",
    owner_basis: "unique_name" as const,
  };
  const latest = {
    ...earlier,
    observed_on: "2026-12-01",
    published_on: "2026-12-08",
    owner_basis: "same_city" as const,
  };
  const calendar = { "110": ["2026-06-30"] };
  const index = operatorIndex([], calendar, [latest, earlier]);
  expect(index({ ...query, as_of: "2026-12-07" })).toMatchObject({ owner_basis: "unique_name" });
  expect(index(query)).toMatchObject({ owner_basis: "same_city", next_check_on: "2026-12-31" });
  expect(
    operatorIndex([], calendar, [
      latest,
      { ...latest, legal_entity_number: next.legal_entity_number },
    ])(query).reason,
  ).toBe("missing_site");
});

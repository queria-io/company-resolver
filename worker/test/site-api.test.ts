import { env } from "cloudflare:test";
import { it, expect } from "vitest";
import { app } from "../src/index";
import { loadJob, expandSegment, processChunk, failMessage, type JobStatus } from "../src/jobs";
import { SITE_COLUMNS } from "../src/site-csv";

const q = {
  service_code: "65",
  establishment_number: "0123456789",
  as_of: "2026-09-30",
  name: "株式会社クエリア",
  address: "東京都千代田区",
};
const path = "/v1/establishments/resolve?" + new URLSearchParams(q);
const version = "a".repeat(64);
const header = Object.keys(q).join(",");
const csv =
  header +
  "\n" +
  Object.values(q).join(",") +
  "\n" +
  Object.values({ ...q, as_of: "invalid" }).join(",") +
  "\n";
function setup(notice = false) {
  let release = version;
  const assets = new Proxy(env.ASSETS, {
    get(target, key) {
      if (key !== "fetch") return Reflect.get(target, key);
      return async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/operators/manifest.json")
          return Response.json({
            version: release,
            credits: notice ? ["市公報"] : [],
            dates: { "65": ["2026-03-31"] },
          });
        if (path === "/operators/" + release + "/" + (3456789 % 4096) + ".json")
          return Response.json({
            ...(notice
              ? {
                  "notice:65/0123456789": [
                    {
                      action: "closed",
                      effective_on: "2026-04-01",
                      published_on: "2026-06-01",
                      attribution: "市公報",
                      source_url: "https://example.org/closure",
                      source_sha256: version,
                    },
                  ],
                }
              : {}),
            "65/0123456789": [
              {
                name: q.name,
                address: q.address,
                legal_entity_number: "9000000000000",
                corporate_name: "○○法人",
                observed_on: "2026-03-31",
                source_url: "https://example.org/data",
                source_sha256: version,
              },
            ],
          });
        return target.fetch(request);
      };
    },
  });
  const bindings = { ...env, ASSETS: assets };
  const post = (body = csv, query = "") =>
    app.request("/v1/jobs?mode=site" + query, { method: "POST", body }, bindings);
  const job = async () => {
    const res = await post();
    expect(res.status).toBe(202);
    const { id } = await res.json<JobStatus>();
    const job = await loadJob(bindings, id);
    if (!job) throw Error("missing job");
    await expandSegment(bindings, job, 0);
    return { id, segment: 0, chunk: 0 };
  };
  return {
    bindings,
    post,
    job,
    advance: () => {
      release = "b".repeat(64);
    },
  };
}
it("validates query and keeps the site number separate from a name match", async () => {
  const { bindings } = setup();
  const res = await app.request(path, {}, bindings);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    operator_version: version,
    status: "candidates",
    candidates: expect.arrayContaining(["9000000000000"]),
    relation: { reason: "prior", observed_on: "2026-03-31" },
  });
  for (const suffix of ["&service_code=64", "&truth=1"])
    expect((await app.request(path + suffix, {}, bindings)).status).toBe(400);
  expect((await app.request(path, {}, env)).status).toBe(503);
});
it("processes a site CSV, preserves invalid rows and rejects ambiguous headers", async () => {
  const { bindings, job, post } = setup();
  for (const body of ["name\na", header + ",status\na", header + ",name\na"])
    expect((await post(body)).status).toBe(400);
  expect((await post(csv, "&address_kind=site")).status).toBe(400);
  const task = await job();
  await processChunk(bindings, task);
  const url = "/v1/jobs/" + task.id;
  expect(await (await app.request(url, {}, bindings)).json()).toMatchObject({
    status: "done",
    source: { operator_version: version },
  });
  const res = await app.request(url + "/result", {}, bindings);
  const lines = (await res.text()).trim().split("\r\n");
  expect(lines[0]).toBe([header, ...SITE_COLUMNS].join(","));
  expect(lines[1]).toContain(",candidates,9000000000000,prior,");
  expect(lines[2]).toContain(",invalid,");
});
it("restarts on a ledger change and preserves the error column count", async () => {
  const { bindings, job, advance } = setup();
  const task = await job();
  advance();
  await processChunk(bindings, task);
  expect(await loadJob(bindings, task.id)).toMatchObject({
    generation: 1,
    operator_version: "b".repeat(64),
  });
  const other = await job();
  await expect(processChunk(env, other)).rejects.toThrow("ledger");
  await failMessage(env, { ...other, kind: "chunk" });
  const result = await app.request("/v1/jobs/" + other.id + "/result", {}, bindings);
  const [head, line] = (await result.text()).trim().split("\r\n");
  expect(line).toContain(",error,");
  expect(line.split(",")).toHaveLength(head.split(",").length);
});

it("exposes a related service as evidence, not a confirmed operator", async () => {
  const { bindings } = setup();
  const res = await app.request(path.replace("service_code=65", "service_code=43"), {}, bindings);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    status: "candidates",
    relation: {
      reason: "related_service",
      supporting_service_code: "65",
      legal_entity_number: "9000000000000",
    },
  });
});
it("keeps the public notice and provenance in both the HTTP and batch responses", async () => {
  const { bindings, job } = setup(true);
  const res = await app.request(path, {}, bindings);
  expect(await res.json()).toMatchObject({
    relation: { reason: "notice_review", notice_action: "closed", effective_on: "2026-04-01" },
    attribution: expect.arrayContaining(["市公報"]),
  });
  const task = await job();
  await processChunk(bindings, task);
  const url = "/v1/jobs/" + task.id;
  expect(await (await app.request(url, {}, bindings)).json()).toMatchObject({
    source: { attribution: expect.stringContaining("市公報") },
  });
  const out = await (await app.request(url + "/result", {}, bindings)).text();
  expect(out).toContain(",notice_review,");
  expect(out).toContain(",closed,2026-04-01,2026-06-01");
});

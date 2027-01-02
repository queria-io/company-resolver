import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { EDINET_ATTRIBUTION, HOUJIN_ATTRIBUTION } from "../src/attribution";
import { app } from "../src/index";
import { openapi } from "../src/openapi";

import { LOCAL } from "./local";

describe("API の共通の決めごと", () => {
  it("正引き・batch・候補の検索の応答に出典を付ける", async () => {
    const cases = [
      ["/v1/forward?name=株式会社クエリア", HOUJIN_ATTRIBUTION],
      ["/v1/forward/batch?name=株式会社クエリア", HOUJIN_ATTRIBUTION],
      // 候補の並び順に EDINET の提出者を使う
      ["/v1/autocomplete?name=クエリア", `${HOUJIN_ATTRIBUTION} / ${EDINET_ATTRIBUTION}`],
    ] as const;
    for (const [url, attribution] of cases) {
      const res = await app.request(url, {}, env);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.has("X-Data-Version")).toBe(false);
      const body = (await res.json()) as { source: unknown };
      expect(body.source).toEqual({
        dataset: "queria/company_resolver",
        version: LOCAL,
        attribution,
      });
    }
  });

  it.each([
    "/v1/forward?name=クエリア",
    "/v1/forward/batch?name=クエリア",
    "/v1/autocomplete?name=クエリア",
    "/v1/reverse?legal_entity_number=1180301018771",
    "/v1/securities/7203?country=JP",
    "/v1/jobs/example?key=test",
    "/v1/jobs/example/result?key=test",
  ])("GET の未知のパラメータを拒否する (%s)", async (url) => {
    const res = await app.request(`${url}&limt=1`, {}, env);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: limt" },
    });
  });

  it.each(["/v1/forward/batch", "/v1/jobs"])("POST の未知のクエリを拒否する (%s)", async (url) => {
    const res = await app.request(`${url}?limt=1`, { method: "POST" }, env);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: limt" },
    });
  });

  it.each([true, [5], "0x5", "1e1", 1.5, 21])("整数でない limit を拒否する (%j)", async (limit) => {
    const res = await app.request(
      "/v1/forward/batch",
      { method: "POST", body: JSON.stringify({ queries: [{ name: "クエリア", limit }] }) },
      env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        code: "invalid_request",
        message: "queries[0]: limit must be an integer from 1 to 20",
      },
    });
  });

  it("候補の検索では key と session を受け付ける", async () => {
    const res = await app.request(
      "/v1/autocomplete?name=クエリア&key=test&session=abcdefgh",
      {},
      env,
    );
    expect(res.status).toBe(200);
  });

  it("エラーは code と message を返し、無いパスも JSON の not_found にする", async () => {
    const bad = await app.request("/v1/forward", {}, env);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({
      error: { code: "invalid_request", message: "name is required" },
    });
    const missing = await app.request("/v1/unknown", {}, env);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it.each([
    ["POST", "/v1/forward", "GET"],
    ["DELETE", "/v1/forward/batch", "GET, POST"],
    ["POST", "/v1/autocomplete", "GET"],
    ["POST", "/v1/reverse", "GET"],
    ["POST", "/v1/securities/7203", "GET"],
    ["GET", "/v1/jobs", "POST"],
    ["DELETE", "/v1/jobs/example", "GET"],
    ["POST", "/v1/jobs/example/result", "GET"],
  ])("メソッドが違えば 405 と Allow を返す (%s %s)", async (method, path, allow) => {
    const res = await app.request(path, { method }, env);
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe(allow);
    expect(await res.json()).toEqual({
      error: { code: "method_not_allowed", message: `Use ${allow}` },
    });
  });

  it("仕様書のパスは app の経路とそろっている", async () => {
    const res = await app.request("/openapi.json", {}, env);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as typeof openapi;
    const routes = app.routes
      .filter((r) => r.path.startsWith("/v1/") && r.method !== "ALL")
      .map((r) => `${r.method.toLowerCase()} ${r.path.replace(/:(\w+)(?:\{[^}]*\})?/g, "{$1}")}`);
    const documented = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((m) => `${m} ${path}`),
    );
    expect(new Set(documented)).toEqual(new Set(routes));
    expect((await app.request("/docs", {}, env)).status).toBe(200);
  });
});

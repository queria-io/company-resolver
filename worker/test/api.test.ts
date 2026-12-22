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
      const body = (await (await app.request(url, {}, env)).json()) as { source: unknown };
      expect(body.source).toEqual({
        dataset: "queria/company_resolver",
        version: LOCAL,
        attribution,
      });
    }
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

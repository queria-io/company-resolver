import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import fixtures from "virtual:index-fixture";

import { EDINET_ATTRIBUTION, SEC_ATTRIBUTION } from "../src/attribution";
import { app } from "../src/index";
import { normalizeCode } from "../src/securities";

import { LOCAL } from "./local";

beforeAll(async () => {
  await Promise.all(
    Object.entries(fixtures).map(([path, data]) => env.DATA.put(`fixture/${path}`, data)),
  );
});

const get = (code: string, country?: string) =>
  app.request(
    `/v1/securities/${encodeURIComponent(code)}${country ? `?country=${country}` : ""}`,
    {},
    env,
  );

describe("normalizeCode", () => {
  it.each([
    ["JP", "7203", "72030"],
    ["JP", "130a", "130A0"],
    ["JP", "72030", "72030"],
    ["JP", "720", null],
    ["US", "brk.b", "BRK-B"],
    ["US", "BRK/A", "BRK-A"],
    ["US", "", null],
  ] as const)("%s %s → %s", (country, code, expected) => {
    expect(normalizeCode(country, code)).toBe(expected);
  });
});

describe("/v1/securities/{code}", () => {
  it("4 桁の証券コードから法人番号を返す (country の既定は JP)", async () => {
    const res = await get("9984");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      code: "99840",
      country: "JP",
      companies: [{ id: "1000000000004", name: "クエリア商事株式会社", exchange: null }],
      source: {
        dataset: "queria/company_resolver",
        version: LOCAL,
        attribution: EDINET_ATTRIBUTION,
      },
    });
  });

  it("英字を含む証券コードも引く", async () => {
    const body = await (await get("130A")).json<{ companies: { id: string }[] }>();
    expect(body.companies.map((c) => c.id)).toEqual(["1000000000016"]);
  });

  it("ティッカーから CIK を返す", async () => {
    const res = await get("brk.b", "us");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      code: "BRK-B",
      country: "US",
      companies: [{ id: "0001067983", name: "BERKSHIRE HATHAWAY INC", exchange: "NYSE" }],
      source: {
        dataset: "queria/company_resolver",
        version: LOCAL,
        attribution: SEC_ATTRIBUTION,
      },
    });
  });

  it("「/」で区切ったティッカーはパスにそのまま書いても引く", async () => {
    const res = await app.request("/v1/securities/BRK/B?country=US", {}, env);
    expect(res.status).toBe(200);
    expect((await res.json<{ code: string }>()).code).toBe("BRK-B");
  });

  it("同じティッカーを 2 社が持つときは両方返す", async () => {
    const body = await (await get("DUP", "US")).json<{ companies: { id: string }[] }>();
    expect(body.companies.map((c) => c.id)).toEqual(["0000000001", "0000000002"]);
  });

  it("別の国のコードは引かない", async () => {
    expect((await get("AAPL", "JP")).status).toBe(404);
    expect((await get("99840", "US")).status).toBe(404);
  });

  it("見つからなければ 404、国の誤りは 400", async () => {
    expect((await get("0000")).status).toBe(404);
    expect((await get("AAPL", "GB")).status).toBe(400);
  });
});

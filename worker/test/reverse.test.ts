import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import fixtures from "virtual:index-fixture";

import { HOUJIN_ATTRIBUTION, INVOICE_ATTRIBUTION } from "../src/attribution";
import { app } from "../src/index";

import { LOCAL } from "./local";

beforeAll(async () => {
  await Promise.all(
    Object.entries(fixtures).map(([path, data]) => env.DATA.put(`fixture/${path}`, data)),
  );
});

const reverse = (legalEntityNumber: string) =>
  app.request(
    `/v1/reverse?${new URLSearchParams({ legal_entity_number: legalEntityNumber })}`,
    {},
    env,
  );

describe("/v1/reverse", () => {
  it("法人番号から法人と、旧商号・旧所在地を返す", async () => {
    const res = await reverse("1000000000001");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      legal_entity_number: "1000000000001",
      status: "active",
      name: "株式会社クエリア",
      furigana: null,
      kind: "301",
      postal_code: "1000001",
      prefecture: "東京都",
      city: "千代田区",
      street_number: "1-1",
      local_government_code: "131016",
      assignment_date: "2015-10-05",
      close_date: null,
      close_cause: null,
      successor_legal_entity_number: null,
      former_names: [],
      former_addresses: [
        {
          prefecture: "東京都",
          city: "千代田区",
          street_number: "1-1",
          local_government_code: "131016",
          until: "2020-04-01",
        },
        {
          prefecture: "東京都",
          city: "中央区",
          street_number: "2-2",
          local_government_code: "131024",
          until: "2022-04-01",
        },
      ],
      invoice: {
        registration_number: "T1000000000001",
        status: "registered",
        registration_date: "2023-10-01",
        expire_date: null,
        disposal_date: null,
        as_of: "2026-11-01",
      },
      source: {
        dataset: "queria/company_resolver",
        version: LOCAL,
        reverse_version: LOCAL,
        attribution: `${HOUJIN_ATTRIBUTION} / ${INVOICE_ATTRIBUTION}`,
      },
    });
  });

  it("閉鎖した法人は status を closed にし、閉鎖日と承継先を返す", async () => {
    const company = await (await reverse("1000000000009")).json();
    expect(company).toMatchObject({
      status: "closed",
      close_date: "2023-01-01",
      close_cause: "11",
      successor_legal_entity_number: "1000000000001",
      former_names: [{ name: "クエリア工業株式会社", until: "2023-01-01" }],
    });
  });

  it("適格請求書発行事業者の登録は、失効・取消も状態と日付を返し、登録したことのない法人は null", async () => {
    const invoice = async (n: string) =>
      ((await (await reverse(n)).json()) as { invoice: unknown }).invoice;
    expect(await invoice("1000000000004")).toMatchObject({
      status: "expired",
      expire_date: "2025-03-31",
    });
    expect(await invoice("1000000000009")).toMatchObject({
      status: "revoked",
      disposal_date: "2024-06-30",
    });
    expect(await invoice("1000000000003")).toBeNull();
  });

  it("2 回目はフッターを拠点のキャッシュから取り、行グループだけを読む", async () => {
    const reads = async () => (await reverse("1000000000002")).headers.get("X-R2-Reads");
    expect(Number(await reads())).toBeGreaterThan(1);
    expect(await reads()).toBe("1");
  });

  it("無い法人番号は 404", async () => {
    expect((await reverse("1000000000010")).status).toBe(404);
    expect((await reverse("1000000000099")).status).toBe(404);
  });

  it("13 桁の数字でなければ 400", async () => {
    expect((await reverse("123")).status).toBe(400);
    expect((await app.request("/v1/reverse", {}, env)).status).toBe(400);
  });
});

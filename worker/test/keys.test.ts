import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { app } from "../src/index";
import { type KeyCheck, type KeyCheckResult, keyOf } from "../src/keys";

const keysAnswering = (result: KeyCheckResult) => {
  const seen: KeyCheck[] = [];
  return {
    seen,
    KEYS: {
      check: async (input: KeyCheck) => {
        seen.push(input);
        return result;
      },
    },
  };
};

describe("keyOf", () => {
  it("key の問い合わせを先に見て、無ければ Authorization: Bearer を見る", () => {
    expect(keyOf(new Request("https://x.test/v1?key=qa_a"))).toBe("qa_a");
    const bearer = new Request("https://x.test/v1", { headers: { Authorization: "Bearer qa_b" } });
    expect(keyOf(bearer)).toBe("qa_b");
    expect(keyOf(new Request("https://x.test/v1"))).toBeNull();
  });

  it("Bearer でない Authorization は、キーなしにせずそのまま渡す", () => {
    const token = { headers: { Authorization: "Token qa_b" } };
    expect(keyOf(new Request("https://x.test/v1", token))).toBe("Token qa_b");
  });
});

describe("キーの照合", () => {
  it("照合が断ったら、索引を読まずにそのコードと状態で返す", async () => {
    const { seen, KEYS } = keysAnswering({
      ok: false,
      status: 401,
      code: "invalid_key",
      message: "no",
    });
    const response = await app.request(
      "/v1/reverse?corporate_number=1180301018771&key=qa_x",
      {},
      {
        ...env,
        KEYS,
      },
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: "invalid_key", message: "no" } });
    expect(seen[0]).toMatchObject({ api: "company-resolver", key: "qa_x" });
  });

  it("CSV の一括照合は Pro のキーだけ", async () => {
    const { KEYS } = keysAnswering({ ok: true, tier: "free" });
    const response = await app.request(
      "/v1/jobs",
      { method: "POST", body: "name\nA\n" },
      {
        ...env,
        KEYS,
      },
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "pro_required",
    );
  });

  it("仕様書は照合しない", async () => {
    const { seen, KEYS } = keysAnswering({
      ok: false,
      status: 401,
      code: "invalid_key",
      message: "no",
    });
    expect((await app.request("/openapi.json", {}, { ...env, KEYS })).status).toBe(200);
    expect(seen).toEqual([]);
  });
});

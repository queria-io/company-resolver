import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { app } from "../src/index";

type Body = {
  candidates: {
    legal_entity_number: string;
    name: string;
    city: string | null;
    evidence: object;
  }[];
};

/** 前方一致した候補 (正引きで埋めた候補を除く) の商号 */
const prefixed = (body: Body) =>
  body.candidates
    .filter((c) => ["exact", "prefix"].includes(Object.values(c.evidence)[0] as string))
    .map((c) => c.name);

const suggest = async (name: string, limit?: number) => {
  const params = new URLSearchParams({ name, ...(limit ? { limit: String(limit) } : {}) });
  const res = await app.request(`/v1/autocomplete?${params}`, {}, env);
  return { res, body: (await res.json()) as Body };
};

describe("/v1/autocomplete", () => {
  it("法人の多い接頭辞は、前もって並べた候補を EDINET の提出者、文字列の短い順に返す", async () => {
    const { res, body } = await suggest("クエ");
    expect(res.status).toBe(200);
    expect(body.candidates.map((c) => c.name)).toEqual([
      // 提出者を資本金の大きい順 (クエリア商事 100、有限会社クエリア 50)
      "クエリア商事株式会社",
      "有限会社クエリア",
      "株式会社クエリア",
      "株式会社クエリア",
      "株式会社クエリア",
    ]);
    expect(body.candidates[2]).toMatchObject({
      legal_entity_number: "1000000000001",
      furigana: "クエリア",
      street_number: "1-1",
      prefecture: "東京都",
      city: "千代田区",
      local_government_code: "131016",
      evidence: { name: "prefix" },
    });
  });

  it("入力と全体で一致した商号は exact と示す", async () => {
    const { body } = await suggest("キヤリアバンク", 1);
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0].evidence).toEqual({ name: "exact" });
  });

  it("EDINET の提出者は前半 (半分を切り上げた件数) までにし、残りは提出者でない法人も短い順に並べる", async () => {
    // 提出者は 2 社あるが、limit 2 では 1 社までにして、入力と全体で一致する株式会社クエリアを落とさない
    const { body } = await suggest("クエリア", 2);
    expect(body.candidates.map((c) => [c.name, c.evidence])).toEqual([
      ["クエリア商事株式会社", { name: "prefix" }],
      ["株式会社クエリア", { name: "exact" }],
    ]);
  });

  it("外国法人の提出者は資本金の単位が違うことがあるので、提出者として並べない", async () => {
    const { body } = await suggest("クエ");
    // 1000000000002 (府中市の株式会社クエリア) は外国法人の行にだけある
    expect(body.candidates.findIndex((c) => c.legal_entity_number === "1000000000002")).toBe(3);
  });

  it("法人の多くない接頭辞は、その接頭辞の行から前方一致する法人を、EDINET の提出者を先に返す", async () => {
    const { body } = await suggest("茨城県交通");
    // どちらも提出者で、資本金の大きい茨城県交通サービス (500) を茨城県交通 (50) より先に並べる
    expect(prefixed(body)).toEqual(["茨城県交通サービス株式会社", "茨城県交通株式会社"]);
    expect(prefixed((await suggest("茨城県交通サ")).body)).toEqual(["茨城県交通サービス株式会社"]);
  });

  it("法人格・全角半角・平仮名の違いを揃えて引く", async () => {
    const names = async (q: string) => prefixed((await suggest(q)).body);
    expect(await names("株式会社キヤリア")).toEqual(["株式会社キヤリアバンク"]);
    expect(await names("ｷｬﾘｱ")).toEqual(["株式会社キヤリアバンク"]);
    expect(await names("てすとこうぎよう")).toEqual(["株式会社テスト工業"]);
    expect(await names("茨城県土浦花き")).toEqual(["株式会社茨城県土浦花き市場"]);
  });

  it("フリガナで前方一致した法人は furigana と示し、商号と同じ法人は 1 回だけ返す", async () => {
    const { body } = await suggest("てすとこう");
    expect(body.candidates).toEqual([
      expect.objectContaining({ name: "株式会社テスト工業", evidence: { furigana: "prefix" } }),
    ]);
  });

  it("先頭の「〜法人」を除いた名前でも引く", async () => {
    const { body } = await suggest("茨城県立大");
    expect(prefixed(body)).toEqual(["公立大学法人茨城県立大学"]);
  });

  it("前方一致する法人が足りなければ、正引きの近い商号の候補で埋める", async () => {
    const { body } = await suggest("キャリアバング");
    expect(body.candidates[0]).toMatchObject({
      name: "株式会社キヤリアバンク",
      furigana: null,
      evidence: { name: "edit(1)" },
    });
    const former = await suggest("旧テスト工業");
    expect(former.body.candidates[0]).toMatchObject({
      name: "株式会社テスト工業",
      former_name: "株式会社旧テスト工業",
      evidence: { name: "former" },
    });
  });

  it("近い商号も無ければ空、name が無ければ 400", async () => {
    expect((await suggest("存在しない会社")).body.candidates).toEqual([]);
    expect((await app.request("/v1/autocomplete", {}, env)).status).toBe(400);
  });
});

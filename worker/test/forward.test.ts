import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import { assetFiles, database, type Client } from "../src/assets";
import { citiesIn, forward as forwardOf, loadCities, type Rule } from "../src/forward";
import { townOf } from "../src/normalize";
import worker, { app } from "../src/index";
import type { Answer } from "../src/forward";

const singleResponse = async (query: Record<string, string>) => {
  const res = await app.request(`/v1/forward?${new URLSearchParams(query)}`, {}, env);
  expect(res.status).toBe(200);
  return (await res.json()) as Answer & { source: unknown };
};

const forward = async (query: Record<string, string>): Promise<Answer> => {
  // 出典は別のテストで確かめる。ここでは照合の結果だけを比べる
  const { source: _source, ...answer } = await singleResponse(query);
  return answer;
};

describe("citiesIn", () => {
  it("市区町村で始まる住所の先頭の「県」を、都道府県名と読まない", () => {
    const cities = [
      { local_government_code: "092029", prefecture: "栃木県", city_and_county: "足利市" },
      { local_government_code: "131016", prefecture: "東京都", city_and_county: "千代田区" },
      { local_government_code: "453412", prefecture: "宮崎県", city_and_county: "北諸県郡三股町" },
    ];
    expect(citiesIn("北諸県郡三股町", cities)).toEqual([cities[2]]);
    expect(citiesIn("足利市県町", cities)).toEqual([cities[0]]);
    expect(citiesIn("栃木県足利市県町", cities)).toEqual([cities[0]]);
    expect(citiesIn("東京都足利市県町", cities)).toEqual([]);
  });

  it("都道府県名がありそのままの市区町村名が無ければ、都道府県直後の郡名を除いた町村名で一致させる", () => {
    const cities = [
      { local_government_code: "123293", prefecture: "千葉県", city_and_county: "印旛郡栄町" },
      { local_government_code: "453412", prefecture: "宮崎県", city_and_county: "北諸県郡三股町" },
      { local_government_code: "473278", prefecture: "沖縄県", city_and_county: "中頭郡北中城村" },
      { local_government_code: "473286", prefecture: "沖縄県", city_and_county: "中頭郡中城村" },
    ];
    expect(citiesIn("宮崎県三股町五本松", cities)).toEqual([cities[1]]);
    expect(citiesIn("沖縄県北中城村字仲順", cities)).toEqual([cities[2]]);
    expect(citiesIn("沖縄県中城村字奥間", cities)).toEqual([cities[3]]);
    // 都道府県名が無い場合と都道府県が違う場合は、郡名を除いた町村名で一致させない
    expect(citiesIn("三股町五本松", cities)).toEqual([]);
    expect(citiesIn("東京都三股町五本松", cities)).toEqual([]);
    // 市名の後ろの町字が郡付き町村名と同じでも、先頭一致でないため誤一致しない
    expect(citiesIn("千葉県松戸市栄町", cities)).toEqual([]);
  });

  it("郡名を省略した住所でも市区町村と町字を照合し、別県の同名法人に決めない", async () => {
    const cities = [
      { local_government_code: "292096", prefecture: "奈良県", city_and_county: "生駒市" },
      { local_government_code: "473251", prefecture: "沖縄県", city_and_county: "中頭郡嘉手納町" },
    ];
    const rows = [
      {
        core: "社会福祉法人架空福祉",
        local_government_code: "292096",
        legal_entity_number: "2000000000001",
        legal_form: null,
        name: "社会福祉法人架空福祉",
        former: null,
        town: townOf("架空町1-1"),
      },
      {
        core: "社会福祉法人架空福祉",
        local_government_code: "473251",
        legal_entity_number: "2000000000002",
        legal_form: null,
        name: "社会福祉法人架空福祉",
        former: null,
        town: townOf("字架空1-1"),
      },
    ];
    const stub = {
      cities: { all: async () => cities },
      public_bodies: { all: async () => [] },
      closed_names: { byName: async () => [] },
      exact_names: {
        byName: async (key: string) => rows.filter((r) => r.core === key),
        byText: {
          terms: async () => [{ text: "社会", df: 2, idf: 1 }],
          matches: (async (terms, opts) => {
            const codes = opts?.where?.local_government_code;
            return rows
              .filter(
                (r) =>
                  !codes || (r.local_government_code && codes.includes(r.local_government_code)),
              )
              .map((row) => ({ row, terms }));
          }) as Client["exact_names"]["byText"]["matches"],
        },
      },
    } as unknown as Client;

    const matched = await forwardOf(stub, cities, {
      name: "社会福祉法人架空福祉",
      address: "沖縄県嘉手納町字架空1-1",
    });
    expect(matched.status).toBe("matched");
    expect(matched.results[0]).toMatchObject({
      legal_entity_number: "2000000000002",
      city: "中頭郡嘉手納町",
      evidence: { city: "exact", town: "exact" },
    });

    const partial = { name: "社会福祉法人架空福祉", address: "沖縄県", limit: 1 };
    const ranked = await forwardOf(stub, cities, partial);
    expect(ranked.status).toBe("ambiguous");
    expect(ranked.results[0]).toMatchObject({
      prefecture: "沖縄県",
      evidence: { city: "missing" },
    });
    for (const input of [
      { ...partial, address: "沖縄県不明" },
      { ...partial, address_kind: "site" as const },
    ]) {
      const unchanged = await forwardOf(stub, cities, input);
      expect(unchanged).toEqual(await forwardOf(stub, cities, input, new Set(["prefecture_rank"])));
    }

    const variant = await forwardOf(
      stub,
      cities.map((c) => ({ ...c, city_and_county: c.city_and_county.replace("嘉手納", "聖籠") })),
      { name: "社会福祉法人架空福祉", address: "沖縄県聖篭町字架空1-1" },
    );
    expect(variant.status).toBe("matched");
    expect(variant.results[0]).toMatchObject({
      legal_entity_number: "2000000000002",
      evidence: { city: "exact", town: "exact" },
    });

    const mismatch = await forwardOf(stub, cities, {
      name: "社会福祉法人架空福祉",
      address: "沖縄県嘉手納町字別町1-1",
    });
    expect(mismatch.results[0]).toMatchObject({
      legal_entity_number: "2000000000002",
      evidence: { city: "exact", town: "mismatch" },
    });
  });

  it("郡名を省略し、異体字でも書かれた住所から市区町村を抽出する", () => {
    const cities = [
      { local_government_code: "403440", prefecture: "福岡県", city_and_county: "糟屋郡須惠町" },
      { local_government_code: "153079", prefecture: "新潟県", city_and_county: "北蒲原郡聖籠町" },
    ];
    expect(citiesIn("福岡県須恵町須恵", cities)).toEqual([cities[0]]);
    expect(citiesIn("新潟県聖篭町諏訪山", cities)).toEqual([cities[1]]);
  });

  it("市区町村名の小書き仮名・異体字の表記揺れを揃えて抽出する", () => {
    const cities = [
      {
        local_government_code: "141062",
        prefecture: "神奈川県",
        city_and_county: "横浜市保土ケ谷区",
      },
      { local_government_code: "142077", prefecture: "神奈川県", city_and_county: "茅ヶ崎市" },
      { local_government_code: "122246", prefecture: "千葉県", city_and_county: "鎌ケ谷市" },
      { local_government_code: "042030", prefecture: "宮城県", city_and_county: "塩竈市" },
      { local_government_code: "422045", prefecture: "長崎県", city_and_county: "諫早市" },
      { local_government_code: "403440", prefecture: "福岡県", city_and_county: "糟屋郡須惠町" },
      { local_government_code: "013617", prefecture: "北海道", city_and_county: "檜山郡江差町" },
      { local_government_code: "153079", prefecture: "新潟県", city_and_county: "北蒲原郡聖籠町" },
    ];
    expect(citiesIn("神奈川県横浜市保土ヶ谷区川島町", cities)).toEqual([cities[0]]);
    expect(citiesIn("神奈川県茅ケ崎市萩園", cities)).toEqual([cities[1]]);
    expect(citiesIn("千葉県鎌ヶ谷市南初富", cities)).toEqual([cities[2]]);
    expect(citiesIn("宮城県塩釜市新浜町", cities)).toEqual([cities[3]]);
    expect(citiesIn("宮城県塩竃市西玉川町", cities)).toEqual([cities[3]]);
    expect(citiesIn("長崎県諌早市小長井町小川原浦", cities)).toEqual([cities[4]]);
    expect(citiesIn("福岡県粕屋郡須恵町須恵", cities)).toEqual([cities[5]]);
    expect(citiesIn("北海道桧山郡江差町字橋本町", cities)).toEqual([cities[6]]);
    expect(citiesIn("新潟県北蒲原郡聖篭町諏訪山", cities)).toEqual([cities[7]]);
  });
});

describe("/v1/forward", () => {
  it("商号と住所の市区町村で 1 件に決まれば matched", async () => {
    const answer = await forward({
      name: "株式会社クエリア",
      address: "東京都千代田区紀尾井町1-3",
    });
    expect(answer.status).toBe("matched");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000001",
      evidence: { name: "exact", legal_form: "exact", city: "exact" },
    });
  });

  it("問い合わせの種類をログに書き、入力した名前と住所は書かない", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => lines.push(String(line)));
    await forward({ name: "株式会社クエリア", address: "東京都千代田区紀尾井町1-3" });
    spy.mockRestore();
    const kinds = lines.map((line) => JSON.parse(line)).filter((line) => line.forward);
    expect(kinds).toEqual([
      {
        forward: true,
        via: "single",
        by: "exact",
        status: "matched",
        short: true,
        city: true,
      },
    ]);
    expect(lines.join("")).not.toMatch(/クエリア|紀尾井町|13101/);
  });

  it("住所が無く同じ商号が複数あれば ambiguous で、その数を返す", async () => {
    const answer = await forward({ name: "株式会社クエリア" });
    expect(answer.status).toBe("ambiguous");
    expect(answer.same_name_count).toBe(3);
  });

  it("同じ名前の市は都道府県で区別する", async () => {
    const answer = await forward({ name: "株式会社クエリア", address: "広島県府中市府川町" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000003");
  });

  it("住所の市と区の間に空白があっても、別の市の同じ名前の区と取り違えない", async () => {
    // 東京都中央区の法人。「札幌市 中央区」を東京都中央区と読むと matched になる
    const other = await forward({ name: "株式会社キャリアバンク", address: "札幌市 中央区" });
    expect(other.status).toBe("candidates");
    expect(other.results[0].evidence.city).toBe("mismatch");
    const answer = await forward({ name: "クエリア", address: "北海道 札幌市 中央区" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000005");
  });

  it("住所の先頭に郵便番号があっても、都道府県で市を区別する", async () => {
    const answer = await forward({ name: "株式会社クエリア", address: "〒183-8703 東京都府中市" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000002");
  });

  it("小書きの仮名と法人格の略記は正規化して一致させる", async () => {
    const answer = await forward({ name: "(株)キャリアバンク", address: "東京都中央区" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].evidence.name).toBe("normalized");
  });

  it("法人格が違えば一致とせず、候補として返す", async () => {
    const answer = await forward({ name: "合同会社クエリア", address: "東京都千代田区" });
    expect(answer.status).toBe("candidates");
    expect(answer.results[0].evidence.legal_form).toBe("mismatch");
  });

  it("商号が一致しても住所の市区町村が違えば、候補として返す", async () => {
    const answer = await forward({ name: "株式会社キャリアバンク", address: "大阪府大阪市北区" });
    expect(answer.status).toBe("candidates");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000006",
      evidence: { name: "normalized", city: "mismatch" },
    });
  });

  it("誤字があれば候補として返し、何文字違いかを示す", async () => {
    const answer = await forward({ name: "株式会社クエア", address: "東京都千代田区" });
    expect(answer.status).toBe("candidates");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000001",
      evidence: { name: "edit(1)", city: "exact" },
    });
  });

  it("入力が商号の先頭と一致すれば、そう示して候補に返す", async () => {
    const answer = await forward({ name: "キャリアバ", address: "東京都中央区" });
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000006",
      evidence: { name: "prefix", city: "exact" },
    });
  });

  it("旧商号で 1 件に決まれば matched にし、照合した旧商号を示す", async () => {
    const answer = await forward({ name: "株式会社旧テスト工業", address: "東京都中央区" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000007",
      name: "株式会社テスト工業",
      former_name: "株式会社旧テスト工業",
      evidence: { name: "former", legal_form: "exact", city: "exact" },
    });
  });

  it("旧商号の誤字は、旧商号との編集距離で候補に返す", async () => {
    const answer = await forward({ name: "株式会社旧テスト工", address: "東京都中央区" });
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000007",
      former_name: "株式会社旧テスト工業",
    });
  });

  it("今の商号と旧商号の両方で一致した法人は 1 回だけ並べ、今の商号で示す", async () => {
    const answer = await forward({ name: "茨城県交通サービス", address: "茨城県水戸市" });
    expect(answer.status).toBe("matched");
    expect(answer.same_name_count).toBe(1);
    expect(answer.results.filter((c) => c.legal_entity_number === "1000000000016")).toHaveLength(1);
    expect(answer.results[0]).not.toHaveProperty("former_name");
  });

  it("訂正で直された誤った商号は、旧商号として照合しない", async () => {
    const answer = await forward({ name: "クエリヤ商事株式会社", address: "東京都千代田区" });
    expect(answer.status).not.toBe("matched");
    expect(answer.results.every((c) => c.former_name === undefined)).toBe(true);
  });

  it("法人格を変える前の商号でも照合する", async () => {
    const answer = await forward({ name: "茨城県交通サービス有限会社", address: "茨城県水戸市" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000016",
      evidence: { name: "former", legal_form: "exact" },
    });
  });

  it("どの bigram も無ければ not_found", async () => {
    const answer = await forward({ name: "存在しない名前" });
    expect(answer).toEqual({ status: "not_found", same_name_count: null, results: [] });
  });

  it("name が無ければ 400", async () => {
    const res = await app.request("/v1/forward", {}, env);
    expect(res.status).toBe(400);
  });

  it("name が長すぎれば 400", async () => {
    const res = await app.request(
      `/v1/forward?${new URLSearchParams({ name: "ア".repeat(201) })}`,
      {},
      env,
    );
    expect(res.status).toBe(400);
  });

  it("読んだファイルの数をヘッダーで返す", async () => {
    const res = await app.request(
      `/v1/forward?${new URLSearchParams({ name: "株式会社クエリア" })}`,
      {},
      env,
    );
    expect(Number(res.headers.get("X-Asset-Reads"))).toBeGreaterThan(0);
  });

  it("商号が同じ法人で決まれば、bigram の行は読まない", async () => {
    const pathsRead = async (name: string) => {
      const paths: string[] = [];
      const files = assetFiles(env.ASSETS);
      const read = await database(
        (path) => {
          paths.push(path);
          return files(path);
        },
        { reads: 0, bytes: 0 },
      );
      await forwardOf(read, await loadCities(read), { name, address: "東京都千代田区" });
      return paths.filter((p) => p.includes("byText/rare/") || p.includes("byText/hot/"));
    };
    expect(await pathsRead("株式会社クエリア")).toEqual([]);
    expect((await pathsRead("株式会社クエリ")).length).toBeGreaterThan(0);
  });

  it("引く bigram を決める表は、商号が同じ法人の表と並べて読み始める", async () => {
    const started: string[] = [];
    const files = assetFiles(env.ASSETS);
    let exactDone = false;
    const read = await database(
      (path) => {
        if (path.includes("byText/terms/")) started.push(exactDone ? "after" : "before");
        if (!path.includes("byName/")) return files(path);
        return files(path).then((file) => {
          exactDone = true;
          return file;
        });
      },
      { reads: 0, bytes: 0 },
    );
    await forwardOf(read, await loadCities(read), { name: "株式会社クエア" });
    expect(started.length).toBeGreaterThan(0);
    expect(started.every((s) => s === "before")).toBe(true);
  });
});

describe("/v1/forward の町字の比較 (town_match)", () => {
  it("商号が同じでも町字が違い、末尾が 1 文字欠けた商号と読める法人の町字が合えば、そちらを先に並べて matched にしない", async () => {
    const answer = await forward({ name: "株式会社サンプル", address: "東京都中央区銀座2-4" });
    expect(answer.status).toBe("candidates");
    expect(answer.results.slice(0, 2)).toMatchObject([
      { legal_entity_number: "1000000000018", evidence: { name: "prefix", town: "exact" } },
      { legal_entity_number: "1000000000017", evidence: { name: "exact", town: "mismatch" } },
    ]);
  });

  it("商号と町字が合えば matched", async () => {
    const answer = await forward({ name: "株式会社サンプル", address: "東京都中央区日本橋1-2" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000017",
      evidence: { name: "exact", city: "exact", town: "exact" },
    });
  });

  it("町字が違っても、町字の合う近い商号の法人が無ければ matched", async () => {
    const answer = await forward({ name: "株式会社サンプル", address: "東京都中央区八重洲1-1" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000017",
      evidence: { town: "mismatch" },
    });
  });

  it("町字が違い、同じ都道府県のほかの市区町村に商号が同じ法人があれば matched にしない", async () => {
    const answer = await forward({ name: "株式会社見本運輸", address: "東京都中央区八重洲1-1" });
    expect(answer).toMatchObject({ status: "candidates", same_name_count: 1 });
    expect(answer.results.slice(0, 2)).toMatchObject([
      { legal_entity_number: "1000000000023", evidence: { name: "exact", town: "mismatch" } },
      { legal_entity_number: "1000000000024", evidence: { name: "exact", city: "mismatch" } },
    ]);
  });

  it("商号が同じ法人がほかの市区町村にあっても、町字が合うか、別の都道府県なら matched", async () => {
    const [town, far] = await Promise.all([
      forward({ name: "株式会社見本運輸", address: "東京都中央区日本橋1-2" }),
      forward({ name: "株式会社見本商会", address: "東京都中央区八重洲1-1" }),
    ]);
    expect([town.status, far.status]).toEqual(["matched", "matched"]);
    expect(town.results[0].legal_entity_number).toBe("1000000000023");
    expect(far.results[0].legal_entity_number).toBe("1000000000025");
  });

  it("住所に町字が無ければ、町字は比べない", async () => {
    const answer = await forward({ name: "株式会社サンプル", address: "東京都中央区" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].evidence.town).toBe("missing");
  });
});

describe("/v1/forward の住所の種類 (address_kind)", () => {
  it("本店の住所と分かっていれば、同じ都道府県に商号が同じ法人があっても matched", async () => {
    const answer = await forward({
      name: "株式会社見本運輸",
      address: "東京都中央区八重洲1-1",
      address_kind: "headquarters",
    });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000023");
  });

  it("本店の住所でも、町字の合う近い商号の法人があれば matched にしない", async () => {
    const answer = await forward({
      name: "株式会社サンプル",
      address: "東京都中央区銀座2-4",
      address_kind: "headquarters",
    });
    expect(answer.status).toBe("candidates");
  });

  it("事業所の住所なら、商号が同じ法人がほかの市区町村にあれば、町字が合っても candidates にして両方を返す", async () => {
    const answers = await Promise.all([
      forward({
        name: "株式会社見本運輸",
        address: "東京都中央区日本橋1-2",
        address_kind: "site",
      }),
      forward({
        name: "株式会社見本商会",
        address: "東京都中央区八重洲1-1",
        address_kind: "site",
      }),
    ]);
    expect(answers.map((a) => a.status)).toEqual(["candidates", "candidates"]);
    expect(answers.map((a) => a.results.slice(0, 2).map((c) => c.legal_entity_number))).toEqual([
      ["1000000000023", "1000000000024"],
      ["1000000000025", "1000000000026"],
    ]);
  });

  it("事業所の住所でも、商号が同じ法人が全国に 1 件だけで市区町村が一致すれば matched", async () => {
    const answer = await forward({
      name: "株式会社サンプル",
      address: "東京都中央区八重洲1-1",
      address_kind: "site",
    });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000017");
  });

  it("事業所の住所では、市区町村が分からない入力と、機関の部局の名前は matched にしない", async () => {
    const plain = await Promise.all([
      forward({ name: "株式会社サンプル" }),
      forward({ name: "茨城県土浦土木事務所", address: "茨城県土浦市" }),
    ]);
    const site = await Promise.all([
      forward({ name: "株式会社サンプル", address_kind: "site" }),
      forward({ name: "茨城県土浦土木事務所", address: "茨城県土浦市", address_kind: "site" }),
    ]);
    expect(plain.map((a) => a.status)).toEqual(["matched", "matched"]);
    expect(site.map((a) => a.status)).toEqual(["candidates", "candidates"]);
    expect(site.map((a) => a.results)).toEqual(plain.map((a) => a.results));
  });

  it("単件・まとめて (GET・POST) のどれでも address_kind を読み、誤った値は 400", async () => {
    const query = { name: "株式会社見本商会", address: "東京都中央区八重洲1-1" };
    const get = (path: string, kind: string) =>
      app.request(`${path}?${new URLSearchParams({ ...query, address_kind: kind })}`, {}, env);
    const post = (kind: string) =>
      app.request(
        "/v1/forward/batch",
        { method: "POST", body: JSON.stringify({ queries: [{ ...query, address_kind: kind }] }) },
        env,
      );
    const single = (await (await get("/v1/forward", "site")).json()) as Answer;
    expect(single.status).toBe("candidates");
    for (const res of [await get("/v1/forward/batch", "site"), await post("site")]) {
      const body = (await res.json()) as { results: Answer[] };
      expect(body.results.map((a) => a.status)).toEqual(["candidates"]);
    }
    const invalid = [
      await get("/v1/forward", "branch"),
      await get("/v1/forward/batch", "branch"),
      await post("branch"),
    ];
    expect(invalid.map((res) => res.status)).toEqual([400, 400, 400]);
  });
});

it("医療法人の略記を展開し、同じ商号の会社と区別する", async () => {
  const core = "医療法人社団架空会";
  const active = {
    legal_entity_number: "1000000000001",
    legal_form: null,
    name: core,
    core,
    former: null,
    local_government_code: null,
  };
  const read = {
    closed_names: { byName: async () => [] },
    exact_names: {
      byName: async (key: string) =>
        key === core
          ? [
              {
                ...active,
                legal_entity_number: "1000000000002",
                legal_form: "株式会社",
                name: "株式会社" + core,
              },
              active,
            ]
          : [],
      byText: { terms: async () => [] },
    },
  } as unknown as Client;
  const answer = await forwardOf(read, [], { name: "（医社）架空会" });
  expect(answer.status).toBe("matched");
  expect(answer.results[0]).toMatchObject({
    name: core,
    evidence: { name: "normalized", legal_form: "exact" },
  });
  expect(answer.results[1].evidence.legal_form).toBe("mismatch");
});

it("法人格のない入力で町字が他の法人格の候補にだけ合う場合は保留する", async () => {
  const cities = [
    { local_government_code: "131024", prefecture: "東京都", city_and_county: "中央区" },
  ];
  const active = {
    legal_entity_number: "1000000000001",
    legal_form: "株式会社",
    name: "株式会社架空商会",
    core: "架空商会",
    former: null,
    town: townOf("日本橋"),
    local_government_code: "131024",
  };
  const other = {
    ...active,
    legal_entity_number: "1000000000002",
    legal_form: null,
    name: "社会福祉法人架空商会",
    core: "社会福祉法人架空商会",
    town: townOf("銀座"),
  };
  const similar = {
    ...active,
    legal_entity_number: "1000000000003",
    name: "株式会社架空商館",
    core: "架空商館",
  };
  const read = {
    closed_names: { byName: async () => [] },
    exact_names: {
      byName: async () => [active],
      byText: {
        terms: async () => [{ text: "架空", df: 3, idf: 1 }],
        matches: async (terms: unknown[]) =>
          [active, similar, other].map((row) => ({ row, terms })),
      },
    },
  } as unknown as Client;
  const input = { name: "架空商会", address: "東京都中央区銀座" };
  const answer = await forwardOf(read, cities, input);
  expect(answer.status).toBe("candidates");
  expect(answer.results[1]).toMatchObject({ name: other.name, evidence: { town: "exact" } });
  expect((await forwardOf(read, cities, { ...input, limit: 1 })).status).toBe("candidates");
  expect((await forwardOf(read, cities, { ...input, name: active.name })).status).toBe("matched");
  expect((await forwardOf(read, cities, { ...input, address: "東京都中央区八重洲" })).status).toBe(
    "matched",
  );
});

describe("過去の商号と市区町村の重複", () => {
  it("存続法人が一意でも旧所在地と競合すれば上限や検索経路によらず保留する", async () => {
    const read = await database(assetFiles(env.ASSETS), { reads: 0, bytes: 0 });
    const cities = await loadCities(read);
    const client = {
      ...read,
      exact_names: {
        ...read.exact_names,
        byName: async (key: string) =>
          (await read.exact_names.byName(key)).map((row) => ({
            ...row,
            historical_conflict: true,
          })),
      },
    } as Client;
    const input = { name: "株式会社サンプル", address: "東京都中央区日本橋1-2", limit: 1 };
    for (const off of [new Set<Rule>(), new Set<Rule>(["exact_first"])]) {
      const answer = await forwardOf(client, cities, input, off);
      expect(answer).toMatchObject({
        status: "candidates",
        historical_conflict: true,
        same_name_count: 1,
        results: [{ legal_entity_number: "1000000000017", successor_legal_entity_number: null }],
      });
    }
    expect((await forwardOf(client, cities, input, new Set(["historical_conflict"]))).status).toBe(
      "matched",
    );
    expect(await forwardOf(client, cities, { name: input.name })).not.toHaveProperty(
      "historical_conflict",
    );
  });
});

describe("/v1/forward の閉鎖した法人 (closed_company)", () => {
  it("商号が同じ閉鎖した法人を、閉鎖日と承継先つきで候補の先頭に返し、matched にしない", async () => {
    const answer = await forward({ name: "旧クエリア株式会社", address: "東京都千代田区" });
    expect(answer).toMatchObject({ status: "candidates", same_name_count: 0 });
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000009",
      status: "closed",
      close_date: "2023-01-01",
      successor_legal_entity_number: "1000000000001",
      evidence: { name: "exact", city: "exact" },
    });
    expect(answer.results.slice(1).every((c) => c.status === "active")).toBe(true);
  });

  it("住所の市区町村か法人格が違う閉鎖した法人は返さない", async () => {
    const answers = await Promise.all([
      forward({ name: "旧クエリア株式会社", address: "広島県府中市" }),
      forward({ name: "旧クエリア有限会社", address: "東京都千代田区" }),
    ]);
    expect(answers.flatMap((a) => a.results).every((c) => c.status === "active")).toBe(true);
  });

  it("商号と市区町村が同じで町字が違う閉鎖法人を確定値と分けて返す", async () => {
    const answer = await forward({ name: "株式会社サンプル", address: "東京都中央区日本橋1-2" });
    expect(answer.status).toBe("matched");
    expect(answer.results.slice(0, 2)).toMatchObject([
      { status: "active", legal_entity_number: "1000000000017" },
      {
        status: "closed",
        legal_entity_number: "1000000000019",
        successor_legal_entity_number: null,
        evidence: { town: "mismatch" },
      },
    ]);
  });

  it("同市の閉鎖法人は他市の同名法人より前に1件だけ返し、上限1なら先頭を保つ", async () => {
    const read = await database(assetFiles(env.ASSETS), { reads: 0, bytes: 0 });
    const cities = await loadCities(read);
    const input = { name: "株式会社サンプル", address: "東京都中央区日本橋1-2" };
    const client = {
      ...read,
      exact_names: {
        ...read.exact_names,
        byName: async (key: string) => {
          const rows = await read.exact_names.byName(key);
          return [
            ...rows,
            { ...rows[0], legal_entity_number: "1000000000100", local_government_code: "131016" },
          ];
        },
      },
      closed_names: {
        byName: async (key: string) => {
          const rows = await read.closed_names.byName(key);
          return [...rows, { ...rows[0], legal_entity_number: "1000000000101" }];
        },
      },
    } as Client;
    const answer = await forwardOf(client, cities, input);
    expect(answer.status).toBe("matched");
    expect(answer.results.map((r) => r.legal_entity_number)).toEqual([
      "1000000000017",
      "1000000000019",
      "1000000000100",
    ]);
    for (const limit of [1, 2]) {
      const short = await forwardOf(client, cities, { ...input, limit });
      expect(short.status).toBe("matched");
      expect(short.results).toEqual(answer.results.slice(0, limit));
    }
  });

  it("他市の閉鎖法人は承継先番号が先頭と一致するときだけ保留して返す", async () => {
    const read = await database(assetFiles(env.ASSETS), { reads: 0, bytes: 0 });
    const cities = await loadCities(read);
    const input = { name: "株式会社サンプル", address: "東京都中央区日本橋1-2" };
    for (const linked of [false, true]) {
      const client = {
        ...read,
        closed_names: {
          byName: async (key: string) =>
            (await read.closed_names.byName(key)).map((row) => ({
              ...row,
              local_government_code: "131016",
              successor_legal_entity_number: linked ? "1000000000017" : "1000000000001",
            })),
        },
      } as Client;
      for (const limit of [1, 2, 5]) {
        const answer = await forwardOf(client, cities, { ...input, limit });
        expect(answer.status).toBe(linked ? "candidates" : "matched");
        expect(answer.results[0].legal_entity_number).toBe("1000000000017");
        expect(answer.results.some((p) => p.status === "closed")).toBe(linked && limit > 1);
        if (linked && limit > 1) expect(answer.results[1].evidence.city).toBe("mismatch");
      }
    }
  });

  it("同じ町字の同名法人は承継関係を推測せず保留する", async () => {
    const read = await database(assetFiles(env.ASSETS), { reads: 0, bytes: 0 });
    const cities = await loadCities(read);
    const client = {
      ...read,
      closed_names: {
        byName: async (key: string) =>
          (await read.closed_names.byName(key)).map((row) => ({
            ...row,
            town: townOf("日本橋1-2"),
          })),
      },
    } as Client;
    const answer = await forwardOf(client, cities, {
      name: "株式会社サンプル",
      address: "東京都中央区日本橋1-2",
    });
    expect(answer).toMatchObject({ status: "candidates", same_name_count: 1 });
    expect(answer.results.slice(0, 2)).toMatchObject([
      { status: "active", legal_entity_number: "1000000000017" },
      { status: "closed", successor_legal_entity_number: null },
    ]);
  });

  it("承継先と旧法人の番号を区別し、候補の上限や検索経路で確定判定を変えない", async () => {
    const read = await database(assetFiles(env.ASSETS), { reads: 0, bytes: 0 });
    const cities = await loadCities(read);
    const input = { name: "株式会社サンプル", address: "東京都中央区日本橋1-2" };
    const lookup = read.closed_names.byName;
    const client = {
      ...read,
      closed_names: {
        byName: async (key: string) =>
          (await lookup(key)).map((row) => ({
            ...row,
            successor_legal_entity_number: "1000000000017",
          })),
      },
    } as Client;
    for (const off of [new Set<Rule>(), new Set<Rule>(["exact_first"])]) {
      const answer = await forwardOf(client, cities, input, off);
      expect(answer.status).toBe("candidates");
      expect(answer.results.slice(0, 2)).toMatchObject([
        { legal_entity_number: "1000000000017", status: "active" },
        {
          legal_entity_number: "1000000000019",
          status: "closed",
          successor_legal_entity_number: "1000000000017",
        },
      ]);
      expect(answer.results.filter((p) => p.legal_entity_number === "1000000000019")).toHaveLength(
        1,
      );
      expect(await forwardOf(client, cities, { ...input, limit: 1 }, off)).toMatchObject({
        status: "candidates",
        results: [answer.results[0]],
      });
    }
  });

  it("町字が閉鎖した法人とだけ合えば、商号が同じ現存する法人に決めない", async () => {
    const answer = await forward({ name: "株式会社サンプル", address: "東京都中央区新富1-1" });
    expect(answer).toMatchObject({ status: "candidates", same_name_count: 1 });
    expect(answer.results.slice(0, 2)).toMatchObject([
      { legal_entity_number: "1000000000019", status: "closed" },
      { legal_entity_number: "1000000000017", status: "active" },
    ]);
  });

  it("閉鎖した法人は same_name_count に数えず、現存する法人の後ろに並べる", async () => {
    const answer = await forward({ name: "株式会社クエリア" });
    expect(answer).toMatchObject({ status: "ambiguous", same_name_count: 3 });
    expect(answer.results.map((c) => c.status)).toEqual([
      "active",
      "active",
      "active",
      "closed",
      "active",
    ]);
  });
});

describe("照合の規則を外したとき (bench/ablate.ts)", () => {
  const run = async (name: string, address: string, off: Rule[]) => {
    const read = await database(assetFiles(env.ASSETS), { reads: 0, bytes: 0 });
    return forwardOf(read, await loadCities(read), { name, address }, new Set(off));
  };

  it("exact_first を外しても、近い商号の検索で同じ条件の法人が 1 件なら matched", async () => {
    const answer = await run("株式会社クエリア", "東京都千代田区紀尾井町1-3", ["exact_first"]);
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000001");
  });

  it("city_match を外しても、matched の法人を 1 位に並べる", async () => {
    const legal = await run("有限会社クエリア", "東京都千代田区", ["city_match"]);
    expect(legal.status).toBe("matched");
    expect(legal.results[0].legal_entity_number).toBe("1000000000005");
  });

  it("score を外せば、入力が商号の先頭と一致しても編集距離で示す", async () => {
    const answer = await run("キャリアバ", "東京都中央区", ["score"]);
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000006",
      evidence: { name: "edit(2)" },
    });
  });

  it("旧商号に一致する候補を上げても、住所が違えば候補のまま返す", async () => {
    const name = "株式会社旧テスト工業";
    const address = "大阪府大阪市北区";
    const before = await run(name, address, ["score"]);
    const after = await run(name, address, []);
    expect(after).toMatchObject({ status: "candidates", same_name_count: 0 });
    expect(after.results[0]).toMatchObject({
      legal_entity_number: "1000000000007",
      former_name: name,
      evidence: { name: "former", city: "mismatch" },
    });
    expect(after.results).toHaveLength(before.results.length);
    expect(after.results).toEqual(expect.arrayContaining(before.results));
  });

  it("town_match を外せば、町字が違っても商号が同じ法人で matched", async () => {
    const answer = await run("株式会社サンプル", "東京都中央区銀座2-4", ["town_match"]);
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000017");
  });

  it("closed_company を外せば、閉鎖した法人は返さない", async () => {
    const answer = await run("旧クエリア株式会社", "東京都千代田区", ["closed_company"]);
    expect(answer.results.every((c) => c.status === "active")).toBe(true);
  });

  it("former_name を外せば、旧商号では照合しない", async () => {
    const answer = await run("株式会社旧テスト工業", "東京都中央区", ["former_name"]);
    expect(answer.status).not.toBe("matched");
    expect(answer.results.every((c) => c.former_name === undefined)).toBe(true);
  });
});

describe("/v1/forward の先頭が法人・機関の名前の入力 (prefix_owner)", () => {
  it("国の機関の部局は、親の機関に照合する", async () => {
    const answer = await forward({ name: "国土交通省関東地方整備局" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000101",
      evidence: { name: "parent" },
    });
  });

  it("先頭が同じ地方公共団体の名前の会社ではなく、地方公共団体に照合する", async () => {
    const answer = await forward({ name: "茨城県土浦土木事務所", address: "茨城県土浦市" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000201");
  });

  it("都道府県名を付けた市区町村の部局も照合する", async () => {
    const answer = await forward({ name: "東京都千代田区役所" });
    expect(answer.results[0].legal_entity_number).toBe("1000000000204");
  });

  it("同じ名前の地方公共団体は、住所の市区町村で絞る", async () => {
    const without = await forward({ name: "府中市役所" });
    expect(without.status).toBe("ambiguous");
    expect(without.same_name_count).toBe(2);
    const withAddress = await forward({ name: "府中市役所", address: "広島県府中市府川町" });
    expect(withAddress.status).toBe("matched");
    expect(withAddress.results[0].legal_entity_number).toBe("1000000000203");
  });

  it("商号の末尾が入力と同じ法人があれば、先頭の機関に寄せない", async () => {
    const answer = await forward({ name: "茨城県立大学" });
    expect(answer.results[0].legal_entity_number).toBe("1000000000012");
    expect(answer.results[0].evidence.name).not.toBe("parent");
  });

  it("入力の先頭が機関の名前より長い法人の商号なら、その法人を候補の先頭に並べ、matched にはしない", async () => {
    const answer = await forward({ name: "茨城県交通土浦営業所" });
    expect(answer.status).toBe("candidates");
    expect(answer.same_name_count).toBe(0);
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000014",
      evidence: { name: "parent" },
    });
    expect(answer.results.map((c) => c.legal_entity_number)).not.toContain("1000000000201");
  });

  it("同じ商号の法人が多いありふれた商号は、先頭の持ち主にしない", async () => {
    const answer = await forward({ name: "クエリアテスト工業" });
    expect(answer.results.map((c) => c.evidence.name)).not.toContain("parent");
    // 住所の市区町村の中では 1 件でも、同じ商号の法人の数は全国で数える
    const withAddress = await forward({ name: "クエリアテスト工業", address: "東京都千代田区" });
    expect(withAddress.results.map((c) => c.evidence.name)).not.toContain("parent");
  });

  it("先頭が別の法人の商号と一致する法人 (子会社) は、その法人自身に照合する", async () => {
    const answer = await forward({ name: "茨城県交通サービス" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000016");
  });

  it("持ち主の商号で始まる別の法人の誤字と読めるなら、持ち主を先頭に並べない", async () => {
    const answer = await forward({ name: "茨城県交通サビース" });
    expect(answer.results[0].legal_entity_number).toBe("1000000000016");
    expect(answer.results.map((c) => c.evidence.name)).not.toContain("parent");
  });

  it("入力が先頭の会社より長い商号の先頭と一致すれば、その会社の末尾が欠けた名前として先に並べる", async () => {
    const answer = await forward({ name: "茨城県交通サー", address: "茨城県水戸市" });
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000016",
      evidence: { name: "prefix" },
    });
  });

  it("子会社の支店の名前は、最も長く一致した子会社を先頭に並べる", async () => {
    const answer = await forward({ name: "茨城県交通サービス水戸支店" });
    expect(answer.status).toBe("candidates");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000016",
      evidence: { name: "parent" },
    });
  });

  it("1 文字違いの商号の法人があれば、誤字として先頭の法人・機関に寄せない", async () => {
    const answer = await forward({ name: "府中市場運輪" });
    expect(answer.results[0].legal_entity_number).toBe("1000000000015");
  });

  it("機関そのものに部局の名前が付いた入力 (茨城県庁) も、親の機関に照合し、同じ法人を 2 回並べない", async () => {
    const answer = await forward({ name: "茨城県庁" });
    expect(answer.status).toBe("matched");
    expect(answer.results[0].legal_entity_number).toBe("1000000000201");
    const numbers = answer.results.map((c) => c.legal_entity_number);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("機関の名前で始まる別の法人の誤字と読めるなら、機関に寄せない", async () => {
    const answer = await forward({ name: "茨城県土浦農業協組同合", address: "茨城県土浦市" });
    expect(answer.status).toBe("candidates");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000022",
      evidence: { name: "edit(2)" },
    });
    expect(answer.results.map((c) => c.evidence.name)).not.toContain("parent");
  });

  it("住所が親の機関と別の場所を指せば matched にしない", async () => {
    const answer = await forward({ name: "茨城県土浦土木事務所", address: "大阪府大阪市北区" });
    expect(answer.status).toBe("candidates");
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000201",
      evidence: { name: "parent", city: "mismatch" },
    });
  });

  it("入力に法人格があれば、先頭の法人・機関に寄せない", async () => {
    const answer = await forward({ name: "株式会社茨城県土浦土木" });
    expect(answer.results.map((c) => c.evidence.name)).not.toContain("parent");
  });
});

const batch = (body: unknown) =>
  app.request(
    "/v1/forward/batch",
    { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } },
    env,
  );

describe("/v1/forward/batch", () => {
  it("問い合わせと同じ順に、1 件ずつの正引きと同じ応答を返す", async () => {
    const queries: Record<string, string>[] = [
      { name: "株式会社クエア", address: "東京都千代田区" },
      { name: "株式会社クエリア", address: "東京都千代田区紀尾井町1-3" },
      { name: "存在しない名前" },
      { name: "株式会社クエリア" },
    ];
    const res = await batch({ queries });
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: Answer[] };
    expect(results.map((r) => r.status)).toEqual([
      "candidates",
      "matched",
      "not_found",
      "ambiguous",
    ]);
    expect(results).toEqual(await Promise.all(queries.map(singleResponse)));
    expect(res.headers.has("X-Data-Version")).toBe(false);
  });

  it.each([
    { queries: [{ name: "クエリア" }], limt: 3 },
    { queries: [{ name: "クエリア" }, { name: "クエア", limt: 3 }] },
  ])("POST の未知のキーを拒否する (%j)", async (body) => {
    const res = await batch(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: limt" },
    });
  });

  it("GET では name と address を繰り返して渡す", async () => {
    const params = new URLSearchParams([
      ["name", "株式会社クエリア"],
      ["address", "東京都千代田区紀尾井町1-3"],
      ["name", "株式会社クエア"],
      ["address", "東京都千代田区"],
    ]);
    const res = await app.request(`/v1/forward/batch?${params}`, {}, env);
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: Answer[] };
    expect(results).toEqual([
      await singleResponse({ name: "株式会社クエリア", address: "東京都千代田区紀尾井町1-3" }),
      await singleResponse({ name: "株式会社クエア", address: "東京都千代田区" }),
    ]);
  });

  it("HEAD では照合しない", async () => {
    const head = (path: string) =>
      worker.fetch(
        new Request(`https://company-resolver.queria.io${path}`, { method: "HEAD" }),
        env,
        createExecutionContext(),
      );
    const batch = await head(
      `/v1/forward/batch?${new URLSearchParams({ name: "株式会社クエリア" })}`,
    );
    expect(batch.status).toBe(200);
    expect(batch.headers.get("X-Asset-Reads")).toBeNull();
    const single = await head(`/v1/forward?${new URLSearchParams({ name: "株式会社クエリア" })}`);
    expect(single.headers.get("X-Asset-Reads")).toBeNull();
  });

  it("GET で address の数が name と違えば 400", async () => {
    const params = new URLSearchParams([
      ["name", "クエリア"],
      ["name", "テスト"],
      ["address", "東京都"],
    ]);
    const res = await app.request(`/v1/forward/batch?${params}`, {}, env);
    expect(res.status).toBe(400);
  });

  it("問い合わせが 20 件を超えれば 400", async () => {
    const res = await batch({ queries: Array.from({ length: 21 }, () => ({ name: "クエリア" })) });
    expect(res.status).toBe(400);
  });

  it("name の無い問い合わせがあれば、その位置を示して 400", async () => {
    const res = await batch({ queries: [{ name: "クエリア" }, { address: "東京都" }] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.message).toContain("queries[1]");
  });

  it("address が長すぎれば 400", async () => {
    const res = await batch({ queries: [{ name: "クエリア", address: "東".repeat(201) }] });
    expect(res.status).toBe(400);
  });

  it("本文が大きすぎれば 413", async () => {
    const res = await batch({ queries: [{ name: "クエリア" }], padding: "x".repeat(100 * 1024) });
    expect(res.status).toBe(413);
  });

  it("本文が JSON でなければ 400", async () => {
    const res = await app.request("/v1/forward/batch", { method: "POST", body: "x" }, env);
    expect(res.status).toBe(400);
  });
});

describe("法人格を含む事業所名 (site_owner)", () => {
  it("本店と市区町村が違う支店名でも、最長一致の法人を確認用に返す", async () => {
    const answer = await forward({
      name: "茨城県交通サービス㈱　土浦支店",
      address: "茨城県土浦市",
      address_kind: "site",
      limit: "1",
    });
    expect(answer.status).toBe("candidates");
    expect(answer.results).toHaveLength(1);
    expect(answer.results[0]).toMatchObject({
      legal_entity_number: "1000000000016",
      evidence: { name: "parent", legal_form: "exact", city: "mismatch" },
    });
  });

  it("本店の市区町村と一致しても確定せず、同名法人を残す", async () => {
    const answer = await forward({ name: "株式会社見本運輸府中営業所", address: "東京都府中市" });
    expect(answer.status).toBe("candidates");
    expect(
      answer.results.filter((p) => p.evidence.name === "parent").map((p) => p.legal_entity_number),
    ).toEqual(["1000000000024", "1000000000023"]);
  });

  it("後株の前までを商号とし、短い別法人に寄せない", async () => {
    const answer = await forward({ name: "茨城県交通東日本株式会社水戸支店" });
    expect(answer.results.map((r) => r.evidence.name)).not.toContain("parent");
  });

  it("旧商号だけが同じ法人格のときや、事業所名と判断できないときは寄せない", async () => {
    for (const name of [
      "茨城県交通サービス有限会社水戸支店",
      "株式会社茨城県交通サービス水戸支店協会",
      "合同会社茨城県交通水戸営業所",
    ]) {
      const answer = await forward({ name });
      expect(answer.results.map((r) => r.evidence.name)).not.toContain("parent");
    }
  });
});

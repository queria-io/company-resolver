import { expect, it } from "vitest";
import { publishedFile } from "../src/published";

it("allows private reads only at the pinned revision", async () => {
  const revision = "a".repeat(64);
  const env = {
    SDB_PUBLISHED_TOKEN: "private",
    ASSETS: {
      fetch: async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === "/data/version.json") return Response.json({ revision });
        return path === "/data/parquet/index/1.parquet"
          ? new Response("content")
          : new Response(null, { status: 404 });
      },
    } as unknown as Fetcher,
  };
  const get = (path: string, tag = "", token = "private") =>
    publishedFile(
      new Request("https://example.com/_sdb/data/" + path, {
        headers: { Authorization: "Bearer " + token, "If-Match": tag },
      }),
      env,
    );
  expect((await get("version.json", "", "invalid")).status).toBe(404);
  expect((await get("private.json")).status).toBe(404);
  const manifest = await get("version.json");
  expect(manifest.status).toBe(200);
  const tag = manifest.headers.get("etag")!;
  expect((await get("parquet/index/1.parquet", '"older"')).status).toBe(412);
  expect((await get("parquet/index/2.parquet", tag)).status).toBe(204);
  expect(await (await get("parquet/index/1.parquet", tag)).text()).toBe("content");
});

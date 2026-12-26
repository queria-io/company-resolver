import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import files from "virtual:index-fixture";

import { BUILD } from "./local";
import { bucketFiles, type AssetLog } from "../src/assets";
import { search } from "../src/sdb.r2.generated";

const { host, pin } = search.destination;
const pointer = `current/${pin.current}.json`;
const text = (data: ArrayBuffer) => new TextDecoder().decode(data);
const manifest = JSON.parse(text(files["assets/data/version.json"]));

/** テストの索引を、sdb deploy と同じ配置で R2 に置いて切り替える */
const deploy = async (revision: string) => {
  const root = `builds/${revision}/`;
  await env.TEST_INDEX.put(root + "data/version.json", JSON.stringify({ ...manifest, revision }));
  for (const [path, data] of Object.entries(files))
    if (path.startsWith(BUILD))
      await env.TEST_INDEX.put(root + "data/" + path.slice(BUILD.length), data);
  const selected = { sourceVersion: manifest.sourceVersion, revision, preload: {}, percent: 100 };
  await env.TEST_INDEX.put(pointer, JSON.stringify({ format: 1, versions: [selected] }));
};
const [first, second] = ["1".repeat(64), "2".repeat(64)];

describe("R2 に置いた索引", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  it("Worker のデプロイなしで、切り替えたバージョンを 1 分以内に読む", async () => {
    expect(host).toMatchObject({ delivery: "versioned", range: true });
    await deploy(first);
    const { database } = await import("../src/assets");
    const { forward, loadCities } = await import("../src/forward");
    const paths: string[] = [];
    const bucket = bucketFiles(env.TEST_INDEX);
    const stored = Object.assign(
      (path: string) => {
        paths.push(path);
        return bucket(path);
      },
      {
        range: (path: string, offset: number, length: number) => {
          paths.push(path);
          return bucket.range!(path, offset, length);
        },
      },
    );
    const log: AssetLog = { reads: 0, bytes: 0 };
    const answer = async () => {
      const read = await database(stored, log);
      const { results } = await forward(read, await loadCities(read), {
        name: "株式会社クエリア",
        address: "東京都千代田区",
      });
      return results[0].legal_entity_number;
    };
    const read = async () => {
      paths.length = 0;
      const number = await answer();
      return { number, paths: [...paths] };
    };
    const opened = await read();
    expect(opened.number).toBe("1000000000001");
    expect(opened.paths.slice(0, 2)).toEqual([pointer, `builds/${first}/data/version.json`]);
    expect(log.reads).toBeGreaterThan(0);

    // 2 回目は、バージョンも市区町村の一覧も読み直さない
    const again = await read();
    expect(again.paths.some((path) => /current|version\.json|cities/.test(path))).toBe(false);

    await deploy(second);
    expect((await read()).paths.every((path) => path.startsWith(`builds/${first}/`))).toBe(true);
    vi.setSystemTime(Date.now() + 61_000);
    const switched = await read();
    expect(switched.number).toBe("1000000000001");
    expect(switched.paths[0]).toBe(pointer);
    expect(switched.paths).toContain(`builds/${second}/data/parquet/cities/all.parquet`);
  });

  it("前のバージョンを覚えている isolate は、始まったばかりのジョブをやり直さない", async () => {
    await deploy(first);
    const { loadIndex, indexFiles } = await import("../src/assets");
    const jobs = await import("../src/jobs");
    const onBucket = { ...env, INDEX: env.TEST_INDEX };
    await loadIndex(indexFiles(onBucket));
    await deploy(second);
    const job = await jobs.createJob(onBucket, new Response("name\n株式会社クエリア\n").body!, {
      encoding: "utf-8",
      nameColumn: "name",
      addressColumn: undefined,
      limit: async () => true,
      version: manifest.sourceVersion,
      revision: second,
    });
    if ("error" in job) throw new Error(job.error);
    const saved = await jobs.loadJob(onBucket, job.id);
    await jobs.expandSegment(onBucket, saved!, 0);
    await jobs.processChunk(onBucket, { id: job.id, segment: 0, chunk: 0 });
    expect((await jobs.loadJob(onBucket, job.id))?.generation ?? 0).toBe(0);
    expect((await jobs.jobStatus(onBucket, job)).status).toBe("done");
  });
});

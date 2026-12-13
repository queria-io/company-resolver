import { createExecutionContext, env, getQueueResult, createMessageBatch } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import fixtures from "virtual:index-fixture";

import { HOUJIN_ATTRIBUTION, INVOICE_ATTRIBUTION } from "../src/attribution";
import worker, { app } from "../src/index";
import {
  CHUNK_ROWS,
  type JobMessage,
  type JobStatus,
  SEGMENT_ROWS,
  createJob,
  expandSegment,
  failMessage,
  loadJob,
  processChunk,
} from "../src/jobs";

const post = (csv: string, query = "") =>
  app.request(`/v1/jobs${query}`, { method: "POST", body: csv }, env);

/** ジョブのチャンクをすべて処理する (キューの配達を待たずに、同じ処理をテストから呼ぶ) */
const processAll = async ({ id }: JobStatus) => {
  const job = await loadJob(env, id);
  if (!job) throw new Error(`missing job ${id}`);
  for (const [segment, rows] of job.segment_rows.entries()) {
    await expandSegment(env, job, segment);
    for (let chunk = 0; chunk * CHUNK_ROWS < rows; chunk++) {
      await processChunk(env, { id, segment, chunk });
    }
  }
};

/** ジョブを作り、チャンクをすべて処理する */
const run = async (csv: string, query = "") => {
  const res = await post(csv, query);
  expect(res.status).toBe(202);
  const job = (await res.json()) as JobStatus;
  await processAll(job);
  return job;
};

const consume = async (queue: string, body: JobMessage) => {
  const batch = createMessageBatch<JobMessage>(queue, [
    { id: "m1", timestamp: new Date(), attempts: 1, body },
  ]);
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
};

const status = async (id: string) =>
  (await (await app.request(`/v1/jobs/${id}`, {}, env)).json()) as JobStatus;

// 結果の郵便番号・丁目番地等・インボイスは逆引きの索引から引く
beforeAll(async () => {
  await Promise.all(
    Object.entries(fixtures).map(([path, data]) => env.DATA.put(`fixture/${path}`, data)),
  );
});

describe("/v1/jobs", () => {
  it("CSV を照合し、入力の列の後ろに法人番号と照合の結果を足した CSV を返す", async () => {
    const job = await run(
      "id,name,address\n1,株式会社クエリア,東京都千代田区\n2,クエリア商事株式会社,\n3,,\n",
    );
    expect(job.rows).toBe(3);
    expect(await status(job.id)).toMatchObject({
      status: "done",
      rows: 3,
      processed_rows: 3,
      source: { attribution: `${HOUJIN_ATTRIBUTION} / ${INVOICE_ATTRIBUTION}` },
    });
    const res = await app.request(`/v1/jobs/${job.id}/result`, {}, env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.split("\r\n")).toEqual([
      "﻿id,name,address,legal_entity_number,status,same_name_count,resolved_name,postal_code,prefecture,city,street_number,local_government_code,name_evidence,invoice_registration_number,invoice_status",
      // 郵便番号・丁目番地等・インボイスは候補の 1 位を逆引きした値
      "1,株式会社クエリア,東京都千代田区,1000000000001,matched,1,株式会社クエリア,1000001,東京都,千代田区,1-1,131016,exact,T1000000000001,registered",
      "2,クエリア商事株式会社,,1000000000004,matched,1,クエリア商事株式会社,1000001,東京都,千代田区,1-1,131016,exact,T1000000000004,expired",
      "3,,,,invalid,,,,,,,,,,",
      "",
    ]);
  });

  it("列の名前を name_column・address_column で選べ、Shift_JIS も読む", async () => {
    const csv = new Uint8Array([
      137, 239, 142, 208, 44, 143, 138, 141, 221, 146, 110, 10, 138, 148, 142, 174, 137, 239, 142,
      208, 131, 78, 131, 71, 131, 138, 131, 65, 44, 141, 76, 147, 135, 140, 167, 149, 123, 146, 134,
      142, 115, 10,
    ]);
    const res = await app.request(
      `/v1/jobs?${new URLSearchParams({ encoding: "shift_jis", name_column: "会社", address_column: "所在地" })}`,
      { method: "POST", body: csv },
      env,
    );
    expect(res.status).toBe(202);
    const job = (await res.json()) as JobStatus;
    await processAll(job);
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(text).toContain("株式会社クエリア,広島県府中市,1000000000003,matched");
  });

  it("終わるまでは running で、結果は 409", async () => {
    const res = await post("name\n株式会社クエリア\n");
    const job = (await res.json()) as JobStatus;
    expect(job.status).toBe("running");
    expect((await app.request(`/v1/jobs/${job.id}/result`, {}, env)).status).toBe(409);
  });

  it("キューの consumer がセグメントをチャンクに展開し、チャンクを処理する", async () => {
    const job = (await (await post("name\n株式会社クエリア\n")).json()) as JobStatus;
    const expanded = await consume("company-resolver-jobs", {
      kind: "segment",
      id: job.id,
      segment: 0,
    });
    expect(expanded.explicitAcks).toEqual(["m1"]);
    expect((await status(job.id)).status).toBe("running");
    const processed = await consume("company-resolver-jobs", {
      kind: "chunk",
      id: job.id,
      segment: 0,
      chunk: 0,
    });
    expect(processed.explicitAcks).toEqual(["m1"]);
    expect((await status(job.id)).status).toBe("done");
  });

  it("2 つ以上のセグメントの結果を順に連結する", async () => {
    const names = Array.from({ length: SEGMENT_ROWS + 1 }, (_, i) =>
      i === SEGMENT_ROWS ? "クエリア商事株式会社" : "",
    );
    const job = await run(`name\n${names.join("\n")}\n`);
    expect(job.rows).toBe(SEGMENT_ROWS + 1);
    expect(await status(job.id)).toMatchObject({
      status: "done",
      processed_rows: SEGMENT_ROWS + 1,
    });
    const lines = (await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text()).split(
      "\r\n",
    );
    expect(lines).toHaveLength(SEGMENT_ROWS + 3);
    expect(lines[SEGMENT_ROWS + 1]).toContain("クエリア商事株式会社,1000000000004,matched");
  });

  it("dead letter のキューに移ったメッセージの行は error にしてジョブを終わらせる", async () => {
    const job = (await (await post("name\n株式会社クエリア\n")).json()) as JobStatus;
    const result = await consume("company-resolver-jobs-dlq", {
      kind: "segment",
      id: job.id,
      segment: 0,
    });
    expect(result.explicitAcks).toEqual(["m1"]);
    expect((await status(job.id)).status).toBe("done");
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(text.split("\r\n")[1]).toBe("株式会社クエリア,,error,,,,,,,,,,");
  });

  it("見出しに名前の列が無い・行が無いなどは 400、無いジョブは 404", async () => {
    expect((await post("company\nx\n")).status).toBe(400);
    expect((await post("name\n")).status).toBe(400);
    expect((await post("name\nx\n", "?address_column=addr")).status).toBe(400);
    expect(
      (await app.request("/v1/jobs/00000000-0000-4000-8000-000000000000", {}, env)).status,
    ).toBe(404);
    expect((await app.request("/v1/jobs/abc", {}, env)).status).toBe(404);
  });

  it("閉じていない引用符は 400、content-length の無い大きすぎる本文は 413", async () => {
    expect((await post('name\n"株式会社クエリア\nx\n')).status).toBe(400);
    const big = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("name\n"));
        const block = new TextEncoder().encode(`${"あ".repeat(1_000_000)}\n`);
        for (let i = 0; i < 18; i++) controller.enqueue(block);
        controller.close();
      },
    });
    const res = await app.request(
      "/v1/jobs",
      { method: "POST", body: big, duplex: "half" } as RequestInit,
      env,
    );
    expect(res.status).toBe(413);
  });

  it("行の長い CSV は、セグメントを大きさでも区切る", async () => {
    const long = "あ".repeat(3_000_000);
    const job = await run(`name,memo\n株式会社クエリア,${long}\nクエリア商事株式会社,${long}\n`);
    expect((await loadJob(env, job.id))?.segment_rows).toEqual([1, 1]);
    expect(await status(job.id)).toMatchObject({ status: "done", processed_rows: 2 });
  });

  it("入力が無いセグメントは失敗にし、dead letter のキューで行の数だけ error を置く", async () => {
    const job = (await (await post("name\n株式会社クエリア\n")).json()) as JobStatus;
    await env.JOBS.delete(`jobs/${job.id}/input/0.json`);
    await expect(processAll(job)).rejects.toThrow();
    await failMessage(env, { kind: "segment", id: job.id, segment: 0 });
    expect((await status(job.id)).status).toBe("done");
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(text.split("\r\n").slice(1)).toEqual([",,error,,,,,,,,,,", ""]);
  });

  it("入力が無いチャンクは失敗にし、dead letter のキューで error を置く", async () => {
    const job = (await (await post("name\n株式会社クエリア\n")).json()) as JobStatus;
    const loaded = await loadJob(env, job.id);
    if (!loaded) throw new Error("missing job");
    await expandSegment(env, loaded, 0);
    await env.JOBS.delete(`jobs/${job.id}/input/0/0.json`);
    await expect(processChunk(env, { id: job.id, segment: 0, chunk: 0 })).rejects.toThrow();
    await failMessage(env, { kind: "chunk", id: job.id, segment: 0, chunk: 0 });
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(text.split("\r\n")[1]).toBe("株式会社クエリア,,error,,,,,,,,,,");
  });

  it("チャンクのメッセージを積んだあとのセグメントは、dead letter のキューで error にしない", async () => {
    const job = (await (await post("name\n株式会社クエリア\n")).json()) as JobStatus;
    const loaded = await loadJob(env, job.id);
    if (!loaded) throw new Error("missing job");
    await expandSegment(env, loaded, 0);
    await failMessage(env, { kind: "segment", id: job.id, segment: 0 });
    expect((await status(job.id)).status).toBe("running");
    await processChunk(env, { id: job.id, segment: 0, chunk: 0 });
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(text.split("\r\n")[1]).toContain(",1000000000001,");
  });

  it("作る回数の上限は見出しを確かめたあとに数え、超えたら 429", async () => {
    const calls: string[] = [];
    const limit = async () => {
      calls.push("limit");
      return false;
    };
    const body = (csv: string) => new Response(csv).body ?? new ReadableStream();
    const options = { encoding: "utf-8", nameColumn: "name", limit };
    expect(await createJob(env, body("company\nx\n"), options)).toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
    expect(await createJob(env, body("name\nx\n"), options)).toMatchObject({ status: 429 });
    expect(calls).toEqual(["limit"]);
  });

  it("encoding として復号できない CSV は 400", async () => {
    // Shift_JIS の「会社」を encoding を渡さずに送る
    const csv = new Uint8Array([137, 239, 142, 208, 10, 120, 10]);
    expect((await app.request("/v1/jobs", { method: "POST", body: csv }, env)).status).toBe(400);
  });

  it("結果を置いたあとに dead letter のキューに移ったチャンクは、照合の結果を残す", async () => {
    const job = (await (await post("name\n株式会社クエリア\n")).json()) as JobStatus;
    await processAll(job);
    await consume("company-resolver-jobs-dlq", { kind: "chunk", id: job.id, segment: 0, chunk: 0 });
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(text.split("\r\n")[1]).toContain(",1000000000001,");
  });

  it("列が 1 つの CSV では空の行も invalid の行として結果に残す", async () => {
    const job = await run("name\n株式会社クエリア\n\nクエリア商事株式会社\n");
    expect(job.rows).toBe(3);
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    expect(
      text
        .split("\r\n")
        .slice(1, 4)
        .map((l) => l.split(",")[2]),
    ).toEqual(["ambiguous", "invalid", "matched"]);
  });
});

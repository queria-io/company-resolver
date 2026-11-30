import { createExecutionContext, env, getQueueResult, createMessageBatch } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker, { app } from "../src/index";
import {
  CHUNK_ROWS,
  type JobMessage,
  type JobStatus,
  SEGMENT_ROWS,
  processChunk,
} from "../src/jobs";

const post = (csv: string, query = "") =>
  app.request(`/v1/jobs${query}`, { method: "POST", body: csv }, env);

/** ジョブのチャンクをすべて処理する (キューの配達を待たずに、同じ処理をテストから呼ぶ) */
const processAll = async (job: JobStatus) => {
  for (let segment = 0; segment * SEGMENT_ROWS < job.rows; segment++) {
    const rows = Math.min(SEGMENT_ROWS, job.rows - segment * SEGMENT_ROWS);
    for (let chunk = 0; chunk * CHUNK_ROWS < rows; chunk++) {
      await processChunk(env, { id: job.id, segment, chunk });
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

describe("/v1/jobs", () => {
  it("CSV を照合し、入力の列の後ろに法人番号と照合の結果を足した CSV を返す", async () => {
    const job = await run(
      "id,name,address\n1,株式会社クエリア,東京都千代田区\n2,クエリア商事株式会社,\n3,,\n",
    );
    expect(job.rows).toBe(3);
    expect(await status(job.id)).toMatchObject({ status: "done", rows: 3, processed_rows: 3 });
    const res = await app.request(`/v1/jobs/${job.id}/result`, {}, env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.split("\r\n")).toEqual([
      "﻿id,name,address,corporate_number,status,same_name_count,resolved_name,prefecture,city,lg_code,name_evidence",
      "1,株式会社クエリア,東京都千代田区,1000000000001,matched,1,株式会社クエリア,東京都,千代田区,131016,exact",
      "2,クエリア商事株式会社,,1000000000004,matched,1,クエリア商事株式会社,東京都,千代田区,131016,exact",
      "3,,,,invalid,,,,,,",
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
    await processChunk(env, { id: job.id, segment: 0, chunk: 0 });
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
    expect(text.split("\r\n")[1]).toBe("株式会社クエリア,,error,,,,,,");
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

  it("閉じていない引用符と、content-length の無い大きすぎる本文は 400", async () => {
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
    expect(res.status).toBe(400);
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

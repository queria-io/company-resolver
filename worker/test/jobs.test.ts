import { createExecutionContext, env, getQueueResult, createMessageBatch } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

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

import { LOCAL } from "./local";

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

const candidateColumns =
  "candidate_legal_entity_number,candidate_resolved_name,candidate_postal_code,candidate_prefecture,candidate_city,candidate_street_number,candidate_local_government_code,candidate_name_evidence,candidate_invoice_registration_number,candidate_invoice_status,candidate_legal_entity_status,candidate_close_date,candidate_successor_legal_entity_number";
const emptyCandidates = ",".repeat(13);

describe("/v1/jobs", () => {
  it.each([{ version: "older" }, { revision: "older" }, { revision: undefined }])(
    "版か revision が変われば途中結果を破棄し、同じ ID で全行を再実行する %j",
    async (change) => {
      const csv =
        "name,seq\n" +
        Array.from({ length: CHUNK_ROWS + 1 }, (_, i) => `株式会社クエリア,${i}\n`).join("");
      const { id, expires_at } = (await (await post(csv)).json()) as JobStatus;
      const job = await loadJob(env, id);
      if (!job) throw Error("missing job");
      expect(job.version).toBe(LOCAL);
      expect(job.revision).toBeTruthy();
      await expandSegment(env, job, 0);
      await processChunk(env, { id, segment: 0, chunk: 0 });
      // 次のチャンクでは受付時の記録と同梱の索引の組が違う。
      await env.JOBS.put(`jobs/${id}/job.json`, JSON.stringify({ ...job, ...change }));
      const message = { kind: "chunk", id, segment: 0, chunk: 1 } as const;
      expect((await consume("company-resolver-jobs", message)).explicitAcks).toEqual(["m1"]);
      await failMessage(env, message);
      await processChunk(env, message);
      expect(await env.JOBS.head(`jobs/${id}/output/0/1.csv`)).toBeNull();
      expect(await loadJob(env, id)).toMatchObject({
        generation: 1,
        version: job.version,
        revision: job.revision,
        created_at: job.created_at,
      });
      expect((await status(id)).expires_at).toBe(expires_at);
      // 遅れて書かれた旧世代の結果は進捗にも CSV にも入らない。
      await env.JOBS.put(`jobs/${id}/result/0.csv`, "obsolete");
      expect(await status(id)).toMatchObject({ status: "running", processed_rows: 0 });
      expect((await app.request(`/v1/jobs/${id}/result`, {}, env)).status).toBe(409);
      await consume("company-resolver-jobs", { kind: "segment", id, generation: 1, segment: 0 });
      for (const chunk of [1, 0]) await processChunk(env, { id, segment: 0, chunk, generation: 1 });
      expect(await status(id)).toMatchObject({
        status: "done",
        processed_rows: CHUNK_ROWS + 1,
        source: { version: LOCAL, reverse_version: LOCAL },
      });
      const text = await (await app.request(`/v1/jobs/${id}/result`, {}, env)).text();
      expect(text).not.toContain("obsolete");
      const lines = text.trimEnd().split("\r\n").slice(1);
      expect(lines).toHaveLength(CHUNK_ROWS + 1);
      for (const [index, line] of lines.entries())
        expect(line.split(",").slice(0, 18)).toEqual([
          "株式会社クエリア",
          String(index),
          "",
          "ambiguous",
          "3",
          ...Array(12).fill(""),
          "1000000000001",
        ]);
    },
  );

  it("複数のチャンクが同時に不一致を検出しても次の世代だけを投入する", async () => {
    const { id } = (await (
      await post("name\n" + "株式会社クエリア\n".repeat(CHUNK_ROWS + 1))
    ).json()) as JobStatus;
    const job = await loadJob(env, id);
    await env.JOBS.put(`jobs/${id}/job.json`, JSON.stringify({ ...job, revision: "older" }));
    const sent: JobMessage[] = [];
    const local = {
      ...env,
      JOB_QUEUE: {
        sendBatch: async (items: { body: JobMessage }[]) => {
          sent.push(...items.map((m) => m.body));
        },
      } as unknown as Queue<JobMessage>,
    };
    await Promise.all([0, 1].map((chunk) => processChunk(local, { id, segment: 0, chunk })));
    expect(sent).toEqual([{ kind: "segment", generation: 1, segment: 0, id }]);
    expect((await loadJob(env, id))?.generation).toBe(1);
  });

  it("再投入の2回目の送信が失敗しても元のメッセージの再配達で復旧する", async () => {
    const { id } = (await (await post("name\nx\n")).json()) as JobStatus;
    const job = await loadJob(env, id);
    await env.JOBS.put(
      `jobs/${id}/job.json`,
      JSON.stringify({ ...job, revision: "older", segment_rows: Array(101).fill(1) }),
    );
    const batches: number[] = [];
    const local = {
      ...env,
      JOB_QUEUE: {
        sendBatch: async (items: { body: JobMessage }[]) => {
          batches.push(items.length);
          if (batches.length === 2) throw Error("send failed");
        },
      } as unknown as Queue<JobMessage>,
    };
    const msg = { kind: "chunk", id, segment: 0, chunk: 0 } as const;
    await expect(processChunk(local, msg)).rejects.toThrow("send failed");
    expect((await loadJob(env, id))?.pendingDispatch).toBeTruthy();
    await failMessage(local, msg);
    await processChunk(local, msg);
    expect(batches).toEqual([100, 1, 100, 1]);
    expect((await loadJob(env, id))?.pendingDispatch).toBeUndefined();
    expect((await loadJob(env, id))?.generation).toBe(1);
  });

  it("版が繰り返し変わっても無限に再投入しない", async () => {
    const { id } = (await (await post("name\nx\n")).json()) as JobStatus;
    for (let generation = 0; generation <= 3; generation++) {
      const job = await loadJob(env, id);
      await env.JOBS.put(`jobs/${id}/job.json`, JSON.stringify({ ...job, revision: "other" }));
      await processChunk(env, { id, segment: 0, chunk: 0, generation });
    }
    expect((await status(id)).status).toBe("restart_required");
    const result = await app.request(`/v1/jobs/${id}/result`, {}, env);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: { code: "job_restart_required" } });
  });
  it("版の変更後に完了したチャンクが再配信されても結果は残る", async () => {
    const { id } = await run("name\n株式会社クエリア\n");
    const job = await loadJob(env, id);
    await env.JOBS.put(`jobs/${id}/job.json`, JSON.stringify({ ...job, revision: "older" }));
    await processChunk(env, { id, segment: 0, chunk: 0 });
    expect((await status(id)).status).toBe("done");
  });

  it("CSV を照合し、入力の列の後ろに法人番号と照合の結果を足した CSV を返す", async () => {
    const job = await run(
      "id,name,address\n1,株式会社クエリア,東京都千代田区\n2,クエリア商事株式会社,\n3,,\n",
    );
    expect(job.rows).toBe(3);
    expect(await status(job.id)).toMatchObject({
      status: "done",
      rows: 3,
      processed_rows: 3,
      source: {
        version: LOCAL,
        reverse_version: LOCAL,
        attribution: `${HOUJIN_ATTRIBUTION} / ${INVOICE_ATTRIBUTION}`,
      },
    });
    const res = await app.request(`/v1/jobs/${job.id}/result`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Reverse-Data-Version")).toBe(LOCAL);
    const text = await res.text();
    expect(text.split("\r\n")).toEqual([
      "﻿id,name,address,legal_entity_number,status,same_name_count,resolved_name,postal_code,prefecture,city,street_number,local_government_code,name_evidence,invoice_registration_number,invoice_status,legal_entity_status,close_date,successor_legal_entity_number," +
        candidateColumns,
      // 郵便番号・丁目番地等・インボイスは候補の 1 位を逆引きした値
      "1,株式会社クエリア,東京都千代田区,1000000000001,matched,1,株式会社クエリア,1000001,東京都,千代田区,1-1,131016,exact,T1000000000001,registered,active,," +
        emptyCandidates,
      "2,クエリア商事株式会社,,1000000000004,matched,1,クエリア商事株式会社,1000001,東京都,千代田区,1-1,131016,exact,T1000000000004,expired,active,," +
        emptyCandidates,
      "3,,,,invalid,,,,,,,,,,,,," + emptyCandidates,
      "",
    ]);
  });

  it("5種類の判定が混在するCSVで入力順・IDを守り、未確定の候補を確定欄に入れない", async () => {
    const data = [
      ["003,株式会社クエリア,", "ambiguous"],
      ["002,旧クエリア株式会社,東京都千代田区", "candidates"],
      ["001,存在しない名前,", "not_found"],
      ["004,株式会社クエリア,東京都千代田区", "matched"],
      ["005,,", "invalid"],
      ["006,株式会社クエリア,広島県府中市", "matched"],
      ["007,株式会社クエリア,", "ambiguous"],
      ["008,株式会社クエリア,東京都千代田区", "matched"],
      ["009,株式会社クエリア,広島県府中市", "matched"],
    ];
    const { id } = await run(["id,name,address", ...data.map(([line]) => line)].join("\n"));
    const text = await (await app.request(`/v1/jobs/${id}/result`, {}, env)).text();
    const lines = text.trimEnd().split("\r\n").slice(1);
    expect(lines).toHaveLength(data.length);
    const rows = lines.map((line, i) => {
      const [input, state] = data[i];
      expect(line.startsWith(input + ",")).toBe(true);
      const row = line.split(",").slice(3);
      expect(row).toHaveLength(28);
      expect(row[1]).toBe(state);
      if (state === "matched") {
        expect(row[0]).toBe(input.endsWith("府中市") ? "1000000000003" : "1000000000001");
      } else {
        expect([row[0], ...row.slice(3, 15)]).toEqual(Array(13).fill(""));
      }
      if (state === "ambiguous") expect(row[15]).toBe("1000000000001");
      else if (state !== "candidates") expect(row.slice(15)).toEqual(Array(13).fill(""));
      return row;
    });
    expect(rows[0].slice(1, 3)).toEqual(["ambiguous", "3"]);
    expect(rows[0].slice(15)).toEqual([
      "1000000000001",
      "株式会社クエリア",
      "1000001",
      "東京都",
      "千代田区",
      "1-1",
      "131016",
      "exact",
      "T1000000000001",
      "registered",
      "active",
      "",
      "",
    ]);
    expect(rows[1].slice(1, 3)).toEqual(["candidates", "0"]);
    expect(rows[1][15]).toBe("1000000000009");
    expect(rows[1].slice(-3)).toEqual(["closed", "2023-01-01", "1000000000001"]);
    expect(rows[2].slice(1, 3)).toEqual(["not_found", ""]);
    expect(rows[2].slice(15)).toEqual(Array(13).fill(""));
  });

  it("入力と結果の列名が重なる場合も入力を残し、末尾に今回の結果を追加する", async () => {
    const { id } = await run("name,legal_entity_number,status\n株式会社クエリア,old,matched\n");
    const text = await (await app.request(`/v1/jobs/${id}/result`, {}, env)).text();
    const row = text.split("\r\n")[1].split(",");
    expect(row).toHaveLength(31);
    expect(row.slice(0, 5)).toEqual(["株式会社クエリア", "old", "matched", "", "ambiguous"]);
    expect(row[18]).toBe("1000000000001");
  });

  it("変更前に受け付けたジョブは処理中でも見出しと結果を元の15列で返す", async () => {
    const job = (await (await post("name\n株式会社クエリア\n\n")).json()) as JobStatus;
    const stored = await loadJob(env, job.id);
    if (!stored) throw new Error("missing job");
    delete stored.separate_candidates;
    await env.JOBS.put(`jobs/${job.id}/job.json`, JSON.stringify(stored));
    await processAll(job);
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    const lines = text.trimEnd().split("\r\n");
    expect(lines.map((line) => line.split(",").length)).toEqual([16, 16, 16]);
    expect(lines[0]).not.toContain("candidate_");
    expect(lines[1]).toContain(",1000000000001,ambiguous,3,");
    expect(lines[2]).toContain(",,invalid,");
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

  it("address_kind をすべての行に使い、誤った値は 400", async () => {
    const csv = "name,address\n株式会社見本商会,東京都中央区八重洲1-1\n";
    const res = await post(csv, "?address_kind=site");
    expect(res.status).toBe(202);
    const job = (await res.json()) as JobStatus;
    await processAll(job);
    const text = await (await app.request(`/v1/jobs/${job.id}/result`, {}, env)).text();
    const row = text.split("\r\n")[1].split(",");
    expect(row.slice(2, 4)).toEqual(["", "candidates"]);
    expect(row[17]).toBe("1000000000025");
    expect((await post(csv, "?address_kind=branch")).status).toBe(400);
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
    expect(text.split("\r\n")[1]).toBe("株式会社クエリア,,error,,,,,,,,,,,,," + emptyCandidates);
  });

  it.each([
    ["id,name,name", ""],
    ["name,address,address", ""],
    ["id,supplier,supplier", "?name_column=supplier"],
    ["name,office,office", "?address_column=office"],
    ["id,name", "?address_column=name"],
    ["id,address", "?name_column=address"],
    ["id,,office", "?name_column="],
    ["id,name,", "?address_column="],
  ])("照合する列を一意に選べない %s %s は 400", async (header, query) => {
    expect((await post(header + "\n" + header + "\n", query)).status).toBe(400);
  });

  it("見出しより長い行では余分な入力を切り捨てず、行番号を返す", async () => {
    const res = await post("name,id\n株式会社クエリア,001\n株式会社クエリア,002,secret-id\n");
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("Data row 2");
    expect(text).not.toContain("secret-id");
  });

  it("チャンクが逆順に完了し一部が失敗しても、重複行とID、確定・保留の対応が変わらない", async () => {
    const input = Array.from({ length: CHUNK_ROWS * 2 + 1 }, (_, i) => [
      String(i + 1).padStart(3, "0"),
      i === 1 ? "" : "株式会社クエリア",
      i % 2 ? "東京都千代田区" : "",
      "old",
      "matched",
    ]);
    input[CHUNK_ROWS] = input[0];
    const res = await post(
      ["id,name,address,status,status", ...input.map((row) => row.join(","))].join("\n"),
    );
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as JobStatus;
    const job = await loadJob(env, id);
    if (!job) throw Error("missing job");
    await expandSegment(env, job, 0);
    await failMessage(env, { kind: "chunk", id, segment: 0, chunk: 2 });
    for (const chunk of [1, 0]) await processChunk(env, { id, segment: 0, chunk });
    const result = await app.request(`/v1/jobs/${id}/result`, {}, env);
    expect(result.status).toBe(200);
    const lines = (await result.text()).trimEnd().split("\r\n").slice(1);
    expect(lines).toHaveLength(input.length);
    for (const [i, line] of lines.entries()) {
      const fields = line.split(",");
      expect(fields.slice(0, -28)).toEqual(input[i]);
      const out = fields.slice(-28);
      const state =
        i === CHUNK_ROWS * 2 ? "error" : i === 1 ? "invalid" : i % 2 ? "matched" : "ambiguous";
      expect(out[1]).toBe(state);
      expect(out[0]).toBe(state === "matched" ? "1000000000001" : "");
      expect(out[15]).toBe(state === "ambiguous" ? "1000000000001" : "");
    }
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
    expect(text.split("\r\n").slice(1)).toEqual([",,error,,,,,,,,,,,,," + emptyCandidates, ""]);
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
    expect(text.split("\r\n")[1]).toBe("株式会社クエリア,,error,,,,,,,,,,,,," + emptyCandidates);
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

  it("保存後に応答を失っても入力を消し、保存先の例外に含まれる値をログや応答に出さない", async () => {
    const prefix = "jobs/";
    const keys = async () => (await env.JOBS.list({ prefix })).objects.map((o) => o.key);
    const before = await keys();
    const written: string[] = [];
    const jobs = {
      async put(key: string, data: string) {
        await env.JOBS.put(key, data);
        written.push(key);
        throw new Error("test-only: " + key);
      },
      delete: (paths: string[]) => env.JOBS.delete(paths),
    } as unknown as R2Bucket;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await app.request(
        "/v1/jobs",
        { method: "POST", body: "name\ninput\n" },
        { ...env, JOBS: jobs },
      );
      expect(written).toHaveLength(1);
      expect(await keys()).toEqual(before);
      expect(response.status).toBe(500);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.text()).not.toContain(written[0]);
      expect(log.mock.calls).toEqual([
        ["API request failed", { api: "company-resolver", unavailable: false }],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("受付拒否、処理中、キーの期限切れ、進捗の応答を保存させない", async () => {
    const invalid = await post("other\nx\n");
    const job = await (await post("name\nx\n")).json<JobStatus>();
    const url = "/v1/jobs/" + job.id;
    const progress = await app.request(url, {}, env);
    const pending = await app.request(url + "/result", {}, env);
    const denied = await app.request(
      url + "/result",
      {},
      {
        ...env,
        KEYS: {
          check: async () => ({
            ok: false as const,
            status: 401 as const,
            code: "key_expired" as const,
            message: "Expired",
          }),
        },
      },
    );
    expect([invalid.status, progress.status, pending.status, denied.status]).toEqual([
      400, 200, 409, 401,
    ]);
    for (const response of [invalid, progress, pending, denied]) {
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("受付に失敗したときは書き込んだ入力と管理情報だけ消す", async () => {
    const keys = async () => (await env.JOBS.list({ prefix: "jobs/" })).objects.map((o) => o.key);
    await post("name\nkeep\n");
    const before = await keys();
    expect(before.length).toBeGreaterThan(0);
    const invalid = await post("name\n" + "x\n".repeat(SEGMENT_ROWS) + '"unfinished');
    expect(invalid.status).toBe(400);
    expect(await keys()).toEqual(before);
    const queue = {
      sendBatch: async () => {
        throw Error("unavailable");
      },
    } as unknown as typeof env.JOB_QUEUE;
    await expect(
      createJob({ ...env, JOBS: env.JOBS, JOB_QUEUE: queue }, new Response("name\nx\n").body!, {
        encoding: "utf-8",
        nameColumn: "name",
      }),
    ).rejects.toThrow("unavailable");
    expect(await keys()).toEqual(before);
  });

  it("取得期限の直前だけ結果を返し、期限以降は再配達でも処理しない", async () => {
    const created = await post("name\nx\n");
    expect(created.headers.get("Cache-Control")).toBe("no-store");
    const job = await created.json<JobStatus>();
    await processAll(job);
    const pending = await (await post("name\nx\n")).json<JobStatus>();
    const url = "/v1/jobs/" + job.id;
    const end = Date.parse(job.expires_at);
    expect(end - Date.parse(job.created_at)).toBe(7 * 86400000);
    const clock = vi.spyOn(Date, "now").mockReturnValue(end - 1);
    try {
      const csv = await app.request(url + "/result", {}, env);
      expect(csv.status).toBe(200);
      expect(csv.headers.get("Cache-Control")).toBe("no-store");
      await csv.text();
      clock.mockReturnValue(end);
      for (const path of [url, url + "/result"]) {
        const res = await app.request(path, {}, env);
        expect(res.status).toBe(404);
        expect(res.headers.get("Cache-Control")).toBe("no-store");
      }
      clock.mockReturnValue(Date.parse(pending.expires_at));
      const task = { kind: "segment", id: pending.id, segment: 0 } as const;
      await consume("company-resolver-jobs", task);
      await failMessage(env, task);
      expect(await env.JOBS.head("jobs/" + pending.id + "/expanded/0")).toBeNull();
      expect(await env.JOBS.head("jobs/" + pending.id + "/result/0.csv")).toBeNull();
      expect(await env.JOBS.head("jobs/" + job.id + "/result/0.csv")).not.toBeNull();
    } finally {
      clock.mockRestore();
    }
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
    expect(await createJob(env, body("name,name\nx,y\n"), options)).toMatchObject({ status: 400 });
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

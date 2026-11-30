// 大きな CSV の照合 (/v1/jobs)。受け取った CSV を CHUNK_ROWS 行ずつ R2 に置いてキューに積み、キューの consumer が
// 1 塊ずつ正引きして結果の CSV の塊を R2 に置く。進み具合は結果の塊の数で数え、結果は塊を順につないで返す
import { type AssetLog, assetFiles, rowReader } from "./assets";
import { CsvError, csvLine, parseCsv } from "./csv";
import { type Answer, forwardMany, loadCities } from "./forward";

/** 1 回のジョブの行数の上限 */
export const MAX_ROWS = 100_000;
/** 1 回のジョブの CSV の大きさの上限。content-length の無い本文 (chunked) も読みながら数える */
export const MAX_BODY_BYTES = 50 * 1024 * 1024;
/** 1 つの塊の行数。キューの 1 回の処理で正引きする数 */
export const CHUNK_ROWS = 100;
/** 結果を返す日数。R2 のライフサイクルの規則でも同じ日数で消す */
export const RETENTION_DAYS = 7;
/** name の文字数の上限 (/v1/forward と同じ) */
const MAX_NAME_LENGTH = 200;
const MAX_ADDRESS_LENGTH = 200;

export type JobEnv = { ASSETS: Fetcher; JOBS: R2Bucket; JOB_QUEUE: Queue<JobMessage> };
export type JobMessage = { id: string; chunk: number };

export type Job = {
  id: string;
  created_at: string;
  rows: number;
  chunks: number;
  /** 入力の CSV の見出し */
  header: string[];
  name_column: string;
  address_column: string | null;
};

/** 結果の CSV で、入力の列の後ろに足す列 */
const RESULT_COLUMNS = [
  "corporate_number",
  "status",
  "same_name_count",
  "resolved_name",
  "prefecture",
  "city",
  "lg_code",
  "name_evidence",
];

const jobKey = (id: string) => `jobs/${id}/job.json`;
const inputKey = (id: string, chunk: number) => `jobs/${id}/input/${chunk}.json`;
const outputPrefix = (id: string) => `jobs/${id}/output/`;
const outputKey = (id: string, chunk: number) => `${outputPrefix(id)}${chunk}.csv`;

/** ジョブの ID は UUID */
export const isJobId = (s: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);

/** ReadableStream<Uint8Array> を文字列の塊にする。MAX_BODY_BYTES を超えたら CsvError を投げる */
async function* decode(body: ReadableStream<Uint8Array>, encoding: string): AsyncGenerator<string> {
  const decoder = new TextDecoder(encoding);
  let total = 0;
  for await (const bytes of body) {
    total += bytes.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new CsvError(`CSV は ${MAX_BODY_BYTES / 1024 / 1024} MB までです`);
    }
    yield decoder.decode(bytes, { stream: true });
  }
  yield decoder.decode();
}

/** addressColumn を渡さなければ、見出しに address があるときだけその列を住所にする */
export type CreateOptions = { encoding: string; nameColumn: string; addressColumn?: string };

/**
 * CSV を読み、CHUNK_ROWS 行ずつ R2 に置いてキューに積む。誤りがあれば文言を返す (R2 に置いた塊は保持期間で消える)
 */
export const createJob = async (
  env: JobEnv,
  body: ReadableStream<Uint8Array>,
  options: CreateOptions,
): Promise<Job | string> => {
  try {
    return await readJob(env, body, options);
  } catch (e) {
    if (e instanceof CsvError) return e.message;
    throw e;
  }
};

const readJob = async (
  env: JobEnv,
  body: ReadableStream<Uint8Array>,
  { encoding, nameColumn, addressColumn }: CreateOptions,
): Promise<Job | string> => {
  const id = crypto.randomUUID();
  const rows = parseCsv(decode(body, encoding));
  const first = await rows.next();
  if (first.done) return "CSV が空です";
  const header = first.value;
  const nameAt = header.indexOf(nameColumn);
  if (nameAt < 0) return `見出しに ${nameColumn} の列がありません`;
  if (addressColumn !== undefined && !header.includes(addressColumn)) {
    return `見出しに ${addressColumn} の列がありません`;
  }
  const address = addressColumn ?? (header.includes("address") ? "address" : null);
  let count = 0;
  let chunk: string[][] = [];
  let chunks = 0;
  const flush = async () => {
    await env.JOBS.put(inputKey(id, chunks), JSON.stringify(chunk));
    chunks += 1;
    chunk = [];
  };
  for await (const row of rows) {
    // 空の行 (末尾の改行など) は数えない。列が 1 つの CSV では空の行も企業名が空の行として残す (結果の行を入力とそろえる)
    if (header.length > 1 && row.length === 1 && row[0] === "") continue;
    count += 1;
    if (count > MAX_ROWS) return `1 回のジョブは ${MAX_ROWS} 行までです`;
    chunk.push(row);
    if (chunk.length === CHUNK_ROWS) await flush();
  }
  if (chunk.length > 0) await flush();
  if (count === 0) return "照合する行がありません";
  const job: Job = {
    id,
    created_at: new Date().toISOString(),
    rows: count,
    chunks,
    header,
    name_column: nameColumn,
    address_column: address,
  };
  await env.JOBS.put(jobKey(id), JSON.stringify(job));
  // sendBatch は 1 回に 100 件まで
  const messages = Array.from({ length: chunks }, (_, chunk) => ({ body: { id, chunk } }));
  for (let i = 0; i < messages.length; i += 100) {
    await env.JOB_QUEUE.sendBatch(messages.slice(i, i + 100));
  }
  return job;
};

export const loadJob = async (env: Pick<JobEnv, "JOBS">, id: string): Promise<Job | null> => {
  const object = await env.JOBS.get(jobKey(id));
  if (!object) return null;
  const job = (await object.json()) as Job;
  const expired = Date.now() - Date.parse(job.created_at) > RETENTION_DAYS * 86_400_000;
  return expired ? null : job;
};

/** 終わった塊の数 (結果の塊の数) */
const doneChunks = async (env: Pick<JobEnv, "JOBS">, id: string): Promise<number> => {
  let done = 0;
  let cursor: string | undefined;
  do {
    const page = await env.JOBS.list({ prefix: outputPrefix(id), cursor });
    done += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return done;
};

export type JobStatus = {
  id: string;
  status: "running" | "done";
  rows: number;
  /** 照合を終えた行の数 (塊の単位で数える) */
  processed_rows: number;
  created_at: string;
  expires_at: string;
};

export const jobStatus = async (env: Pick<JobEnv, "JOBS">, job: Job): Promise<JobStatus> => {
  const done = await doneChunks(env, job.id);
  return {
    id: job.id,
    status: done >= job.chunks ? "done" : "running",
    rows: job.rows,
    processed_rows: Math.min(job.rows, done * CHUNK_ROWS),
    created_at: job.created_at,
    expires_at: new Date(Date.parse(job.created_at) + RETENTION_DAYS * 86_400_000).toISOString(),
  };
};

/** 1 行の結果の列 (RESULT_COLUMNS の順)。照合しなかった行は status に invalid */
const resultValues = (answer: Answer | null): (string | number | null)[] => {
  if (!answer) return [null, "invalid", null, null, null, null, null, null];
  const top = answer.candidates[0];
  return [
    top?.corporate_number ?? null,
    answer.status,
    answer.same_name_count,
    top?.name ?? null,
    top?.prefecture ?? null,
    top?.city ?? null,
    top?.lg_code ?? null,
    top?.evidence.name ?? null,
  ];
};

/** 1 つの塊を正引きし、結果の CSV の塊を R2 に置く。同じ塊を 2 回処理しても同じ結果を置く */
export const processChunk = async (env: JobEnv, { id, chunk }: JobMessage): Promise<void> => {
  const job = await loadJob(env, id);
  const input = await env.JOBS.get(inputKey(id, chunk));
  if (!job || !input) return;
  const rows = (await input.json()) as string[][];
  const nameAt = job.header.indexOf(job.name_column);
  const addressAt = job.address_column === null ? -1 : job.header.indexOf(job.address_column);
  const inputs = rows.map((row) => {
    const name = (row[nameAt] ?? "").trim();
    const address = addressAt < 0 ? "" : (row[addressAt] ?? "").trim();
    const ok =
      name !== "" &&
      Array.from(name).length <= MAX_NAME_LENGTH &&
      Array.from(address).length <= MAX_ADDRESS_LENGTH;
    return ok ? { name, address: address || undefined, limit: 1 } : null;
  });
  const log: AssetLog = { reads: 0, bytes: 0 };
  const read = rowReader(assetFiles(env.ASSETS), log);
  const valid = inputs.flatMap((input) => (input ? [input] : []));
  const answers = await forwardMany(read, await loadCities(read), valid);
  let next = 0;
  const lines = rows.map((row, i) => {
    const answer = inputs[i] ? answers[next++] : null;
    // 列の数を見出しにそろえる (足りない列は空、多い列は捨てる)
    const values = job.header.map((_, j) => row[j] ?? "");
    return csvLine([...values, ...resultValues(answer)]);
  });
  await env.JOBS.put(outputKey(id, chunk), lines.join(""), {
    httpMetadata: { contentType: "text/csv; charset=utf-8" },
  });
};

/** 何度処理しても失敗した塊は、行ごとに status を error にして置く (ジョブを終わらせるため) */
export const failChunk = async (
  env: Pick<JobEnv, "JOBS">,
  { id, chunk }: JobMessage,
): Promise<void> => {
  const job = await loadJob(env, id);
  const input = await env.JOBS.get(inputKey(id, chunk));
  if (!job || !input) return;
  const rows = (await input.json()) as string[][];
  const lines = rows.map((row) =>
    csvLine([
      ...job.header.map((_, j) => row[j] ?? ""),
      null,
      "error",
      null,
      null,
      null,
      null,
      null,
      null,
    ]),
  );
  await env.JOBS.put(outputKey(id, chunk), lines.join(""));
};

/** キューの 1 回の処理の試行回数の上限。wrangler.jsonc の max_retries + 1 */
const MAX_ATTEMPTS = 4;

/** キューの consumer。失敗した塊はやり直し、試行回数を使い切ったら error の行にする */
export const consumeJobs = async (batch: MessageBatch<JobMessage>, env: JobEnv): Promise<void> => {
  for (const message of batch.messages) {
    try {
      await processChunk(env, message.body);
      message.ack();
    } catch (e) {
      console.error(e);
      if (message.attempts >= MAX_ATTEMPTS) {
        await failChunk(env, message.body);
        message.ack();
      } else message.retry();
    }
  }
};

/** 結果の CSV。見出しのあとに塊を順につなぐ。Excel で開けるよう先頭に BOM を付ける */
export const resultStream = (env: Pick<JobEnv, "JOBS">, job: Job): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let chunk = -1;
  return new ReadableStream({
    async pull(controller) {
      if (chunk < 0) {
        controller.enqueue(encoder.encode(`﻿${csvLine([...job.header, ...RESULT_COLUMNS])}`));
      } else if (chunk < job.chunks) {
        const object = await env.JOBS.get(outputKey(job.id, chunk));
        if (!object) {
          controller.error(new Error(`missing chunk ${chunk}`));
          return;
        }
        controller.enqueue(new Uint8Array(await object.arrayBuffer()));
      } else {
        controller.close();
        return;
      }
      chunk += 1;
    },
  });
};

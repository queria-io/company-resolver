// 大きな CSV の照合 (/v1/jobs)。1 回の要求と 1 回のキューの処理で R2 とキューを呼ぶ回数を抑えるため、2 段に分割する。
// - 受け付け: CSV を SEGMENT_ROWS 行のセグメントに分割して R2 に置き、セグメントごとのメッセージをキューに積む
// - セグメントのメッセージ: CHUNK_ROWS 行のチャンクのメッセージに展開してキューに積む
// - チャンクのメッセージ: 正引きして結果のチャンクを R2 に置き、セグメントのチャンクがそろえば結果のセグメントに連結する
// 処理に失敗し続けたメッセージは dead letter のキューに移り、その行を status error にして結果を置く (ジョブを必ず終わらせる)。
// 結果は結果のセグメントを順に連結して返す
import { type AssetLog, assetFiles, rowReader } from "./assets";
import { HOUJIN_ATTRIBUTION, INVOICE_ATTRIBUTION, type Source, sourceOf } from "./attribution";
import { CsvError, csvLine, parseCsv } from "./csv";
import { type Answer, forwardMany, loadCities } from "./forward";
import { type DataEnv, openLookup } from "./lookup";
import { type Company } from "./reverse";

/** 1 回のジョブの行数の上限 */
export const MAX_ROWS = 100_000;
/** 1 回のジョブの CSV の大きさの上限。content-length の無い本文 (chunked) も読みながら数える */
export const MAX_BODY_BYTES = 50 * 1024 * 1024;
/** 1 つのセグメントの行数の上限 */
export const SEGMENT_ROWS = 1000;
/**
 * 1 つのセグメントの大きさ (JSON の文字数) の上限。チャンクの処理はセグメントを丸ごと読むので、行の長い CSV でも
 * メモリに収まる大きさで区切る
 */
export const SEGMENT_BYTES = 4 * 1024 * 1024;
/**
 * 1 回のジョブのセグメントの数の上限 (113)。JSON の文字数は引用符・制御文字のエスケープで本文のバイト数より多くなり、
 * 大きさで区切ったセグメントは SEGMENT_BYTES の半分ほどで終わることもあるので、数を読みながら確認する
 */
export const MAX_SEGMENTS = MAX_ROWS / SEGMENT_ROWS + Math.ceil(MAX_BODY_BYTES / SEGMENT_BYTES);
/** 1 つのチャンクの行数。キューの 1 回の処理で正引きする数 (/v1/forward/batch の上限と同じ) */
export const CHUNK_ROWS = 20;
/** 結果を返す日数。R2 のライフサイクルの規則でも同じ日数で消す (worker/README.md のデプロイ) */
export const RETENTION_DAYS = 7;
/** dead letter のキューの名前 (cloudflare.config.ts) */
export const DEAD_LETTER_QUEUE = "company-resolver-jobs-dlq";
/** name の文字数の上限 (/v1/forward と同じ) */
const MAX_NAME_LENGTH = 200;
const MAX_ADDRESS_LENGTH = 200;

export type JobEnv = DataEnv & { ASSETS: Fetcher; JOBS: R2Bucket; JOB_QUEUE: Queue<JobMessage> };
export type JobMessage =
  | { kind: "segment"; id: string; segment: number }
  | { kind: "chunk"; id: string; segment: number; chunk: number };

export type Job = {
  id: string;
  created_at: string;
  rows: number;
  /** 受け付けたときの正引きの索引のバージョン */
  version: string | null;
  /** セグメントごとの行数 */
  segment_rows: number[];
  /** 入力の CSV の見出し */
  header: string[];
  name_column: string;
  address_column: string | null;
};

/** 結果の CSV で、入力の列の後ろに追加する列 */
const RESULT_COLUMNS = [
  "legal_entity_number",
  "status",
  "same_name_count",
  "resolved_name",
  "postal_code",
  "prefecture",
  "city",
  "street_number",
  "local_government_code",
  "name_evidence",
  "invoice_registration_number",
  "invoice_status",
];

const jobKey = (id: string) => `jobs/${id}/job.json`;
const inputKey = (id: string, segment: number) => `jobs/${id}/input/${segment}.json`;
/** チャンクの入力。セグメントを展開するときに置く (チャンクの処理がセグメントを丸ごと読まないように) */
const chunkInputKey = (id: string, segment: number, chunk: number) =>
  `jobs/${id}/input/${segment}/${chunk}.json`;
/** セグメントのチャンクのメッセージをすべて積んだ印 */
const expandedKey = (id: string, segment: number) => `jobs/${id}/expanded/${segment}`;
const chunkPrefix = (id: string, segment?: number) =>
  `jobs/${id}/output/${segment === undefined ? "" : `${segment}/`}`;
const chunkKey = (id: string, segment: number, chunk: number) =>
  `${chunkPrefix(id, segment)}${chunk}.csv`;
const resultPrefix = (id: string) => `jobs/${id}/result/`;
const resultKey = (id: string, segment: number) => `${resultPrefix(id)}${segment}.csv`;

/** セグメントの行数とチャンクの数 */
const segmentRows = (job: Job, segment: number) => job.segment_rows[segment] ?? 0;
const chunksOf = (job: Job, segment: number) => Math.ceil(segmentRows(job, segment) / CHUNK_ROWS);

/** ジョブの ID は UUID */
export const isJobId = (s: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);

/**
 * ReadableStream<Uint8Array> を文字列に順に復号する。MAX_BODY_BYTES を超えたとき、encoding として復号できない
 * バイト列 (encoding を渡さずに Shift_JIS の CSV を送ったときなど) があったときは CsvError を投げる
 */
async function* decode(body: ReadableStream<Uint8Array>, encoding: string): AsyncGenerator<string> {
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: false });
  const decodeOrThrow = (bytes?: Uint8Array) => {
    try {
      return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode();
    } catch {
      throw new CsvError(`Cannot read the CSV as ${encoding}. Check encoding`);
    }
  };
  let total = 0;
  for await (const bytes of body) {
    total += bytes.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new BodyTooLargeError(`The CSV must be at most ${MAX_BODY_BYTES / 1024 / 1024} MB`);
    }
    yield decodeOrThrow(bytes);
  }
  yield decodeOrThrow();
}

/** ジョブを作れなかった理由。status は HTTP の status */
export type JobError = { error: string; status: 400 | 413 | 429 };

/** 本文が MAX_BODY_BYTES を超えた、またはセグメントの数が MAX_SEGMENTS を超えた */
class BodyTooLargeError extends CsvError {}

/**
 * addressColumn を渡さなければ、見出しに address があるときだけその列を住所にする。
 * limit は見出しを確かめたあと、R2 に書く前に 1 回呼ぶ。false なら 429 にする (見出しの誤りは回数に数えない)
 */
export type CreateOptions = {
  encoding: string;
  nameColumn: string;
  addressColumn?: string;
  limit?: () => Promise<boolean>;
  /** 正引きの索引のバージョン (応答の source.version) */
  version?: string | null;
};

/**
 * CSV を読み、SEGMENT_ROWS 行・SEGMENT_BYTES までのセグメントに分割して R2 に置き、キューに積む。誤りがあれば文言を返す (R2 に置いたセグメントは保持期間で消える)
 */
export const createJob = async (
  env: JobEnv,
  body: ReadableStream<Uint8Array>,
  options: CreateOptions,
): Promise<Job | JobError> => {
  try {
    return await readJob(env, body, options);
  } catch (e) {
    if (e instanceof CsvError) {
      return { error: e.message, status: e instanceof BodyTooLargeError ? 413 : 400 };
    }
    throw e;
  }
};

const readJob = async (
  env: JobEnv,
  body: ReadableStream<Uint8Array>,
  { encoding, nameColumn, addressColumn, limit, version = null }: CreateOptions,
): Promise<Job | JobError> => {
  const invalid = (error: string): JobError => ({ error, status: 400 });
  const id = crypto.randomUUID();
  const rows = parseCsv(decode(body, encoding));
  const first = await rows.next();
  if (first.done) return invalid("The CSV is empty");
  const header = first.value;
  if (!header.includes(nameColumn)) return invalid(`The header has no ${nameColumn} column`);
  if (addressColumn !== undefined && !header.includes(addressColumn)) {
    return invalid(`The header has no ${addressColumn} column`);
  }
  if (limit && !(await limit())) {
    return { error: "Too many jobs. Wait a little and call again", status: 429 };
  }
  const address = addressColumn ?? (header.includes("address") ? "address" : null);
  let count = 0;
  let segment: string[][] = [];
  let bytes = 0;
  const segmentRows: number[] = [];
  const flush = async () => {
    if (segmentRows.length >= MAX_SEGMENTS) {
      throw new BodyTooLargeError(`The CSV is too large (at most ${MAX_SEGMENTS} segments)`);
    }
    await env.JOBS.put(inputKey(id, segmentRows.length), JSON.stringify(segment));
    segmentRows.push(segment.length);
    segment = [];
    bytes = 0;
  };
  for await (const row of rows) {
    // 空の行 (末尾の改行など) は数えない。列が 1 つの CSV では空の行も企業名が空の行として残す (結果の行を入力とそろえる)
    if (header.length > 1 && row.length === 1 && row[0] === "") continue;
    count += 1;
    if (count > MAX_ROWS) return invalid(`A job takes at most ${MAX_ROWS} rows`);
    const size = JSON.stringify(row).length + 1;
    if (segment.length > 0 && bytes + size > SEGMENT_BYTES) await flush();
    segment.push(row);
    bytes += size;
    if (segment.length === SEGMENT_ROWS) await flush();
  }
  if (segment.length > 0) await flush();
  if (count === 0) return invalid("The CSV has no rows to match");
  const job: Job = {
    id,
    created_at: new Date().toISOString(),
    rows: count,
    version,
    segment_rows: segmentRows,
    header,
    name_column: nameColumn,
    address_column: address,
  };
  // job.json を先に置く (チャンクの処理は job.json を読む)。キューに積めなければ job.json を消し、ジョブを作らなかったことにする
  await env.JOBS.put(jobKey(id), JSON.stringify(job));
  try {
    // sendBatch は 1 回 100 件まで。セグメントは 113 個までなので 2 回までで積める
    const messages = segmentRows.map((_, segment) => ({
      body: { kind: "segment" as const, id, segment },
    }));
    for (let i = 0; i < messages.length; i += 100) {
      await env.JOB_QUEUE.sendBatch(messages.slice(i, i + 100));
    }
  } catch (e) {
    await env.JOBS.delete(jobKey(id));
    throw e;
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

/** prefix の下のオブジェクトのキー */
const listKeys = async (env: Pick<JobEnv, "JOBS">, prefix: string): Promise<string[]> => {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.JOBS.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
};

export type JobStatus = {
  id: string;
  status: "running" | "done";
  rows: number;
  /** 照合を終えた行の数 (セグメントの単位で数える) */
  processed_rows: number;
  created_at: string;
  expires_at: string;
  source: Source;
};

/** ジョブの結果の出典 */
export const jobSource = (job: Job): Source =>
  sourceOf(job.version ?? null, [HOUJIN_ATTRIBUTION, INVOICE_ATTRIBUTION]);

export const jobStatus = async (env: Pick<JobEnv, "JOBS">, job: Job): Promise<JobStatus> => {
  const done = (await listKeys(env, resultPrefix(job.id))).map((key) =>
    Number(key.slice(resultPrefix(job.id).length, -".csv".length)),
  );
  return {
    id: job.id,
    status: done.length >= job.segment_rows.length ? "done" : "running",
    rows: job.rows,
    processed_rows: done.reduce((sum, segment) => sum + segmentRows(job, segment), 0),
    created_at: job.created_at,
    expires_at: new Date(Date.parse(job.created_at) + RETENTION_DAYS * 86_400_000).toISOString(),
    source: jobSource(job),
  };
};

/** 結果の列が空の行 (status だけ入れる) */
const emptyValues = (status: string) => RESULT_COLUMNS.map((c) => (c === "status" ? status : null));

/**
 * 1 行の結果の列 (RESULT_COLUMNS の順)。照合しなかった行は status に invalid。郵便番号・丁目番地等・インボイスは、
 * 候補の 1 位の法人を逆引きした値 (company)
 */
const resultValues = (
  answer: Answer | null,
  company: Company | null,
): (string | number | null)[] => {
  if (!answer) return emptyValues("invalid");
  const top = answer.candidates[0];
  return [
    top?.legal_entity_number ?? null,
    answer.status,
    answer.same_name_count,
    top?.name ?? null,
    company?.postal_code ?? null,
    top?.prefecture ?? null,
    top?.city ?? null,
    company?.street_number ?? null,
    top?.local_government_code ?? null,
    top?.evidence.name ?? null,
    company?.invoice?.registration_number ?? null,
    company?.invoice?.status ?? null,
  ];
};

/** 照合できなかった行の結果の列 */
const ERROR_VALUES = emptyValues("error");

/** 列の数を見出しにそろえる (足りない列は空、多い列は捨てる) */
const inputValues = (job: Job, row: readonly string[]) => job.header.map((_, j) => row[j] ?? "");

/** セグメントの入力の行。入力のセグメントが無ければ null */
const segmentInput = async (env: Pick<JobEnv, "JOBS">, job: Job, segment: number) => {
  const input = await env.JOBS.get(inputKey(job.id, segment));
  return input ? ((await input.json()) as string[][]) : null;
};

/** チャンクの入力の行 (入力のセグメントの中の CHUNK_ROWS 行) */
const sliceChunk = (rows: string[][], chunk: number) =>
  rows.slice(chunk * CHUNK_ROWS, (chunk + 1) * CHUNK_ROWS);

/** チャンクの入力の行。展開で置いたチャンクの入力が無ければ null */
const chunkRows = async (env: Pick<JobEnv, "JOBS">, job: Job, segment: number, chunk: number) => {
  const input = await env.JOBS.get(chunkInputKey(job.id, segment, chunk));
  return input ? ((await input.json()) as string[][]) : null;
};

/**
 * セグメントのメッセージを展開する。セグメントの入力を 1 回だけ読んでチャンクの入力に分けて置き、
 * チャンクのメッセージを積んでから、積んだ印を置く。やり直しても同じものを置き、同じメッセージを積む
 */
export const expandSegment = async (env: JobEnv, job: Job, segment: number): Promise<void> => {
  const rows = await segmentInput(env, job, segment);
  if (!rows) throw new Error(`missing input ${job.id}/${segment}`);
  const chunks = chunksOf(job, segment);
  await Promise.all(
    Array.from({ length: chunks }, (_, chunk) =>
      env.JOBS.put(chunkInputKey(job.id, segment, chunk), JSON.stringify(sliceChunk(rows, chunk))),
    ),
  );
  await env.JOB_QUEUE.sendBatch(
    Array.from({ length: chunks }, (_, chunk) => ({
      body: { kind: "chunk" as const, id: job.id, segment, chunk },
    })),
  );
  await env.JOBS.put(expandedKey(job.id, segment), "");
};

/**
 * セグメントのチャンクの結果がそろっていれば、順に連結して結果のセグメントを置く。
 * 最後の 2 つのチャンクが同時に終わって 2 回置いても、中身は同じ
 */
const completeSegment = async (env: Pick<JobEnv, "JOBS">, job: Job, segment: number) => {
  const chunks = chunksOf(job, segment);
  if ((await listKeys(env, chunkPrefix(job.id, segment))).length < chunks) return;
  const parts = await Promise.all(
    Array.from({ length: chunks }, async (_, chunk) => {
      const object = await env.JOBS.get(chunkKey(job.id, segment, chunk));
      if (!object) throw new Error(`missing chunk ${segment}/${chunk}`);
      return object.text();
    }),
  );
  await env.JOBS.put(resultKey(job.id, segment), parts.join(""));
};

/** 1 つのチャンクを正引きし、結果のチャンクを R2 に置く。同じチャンクを 2 回処理しても同じ結果を置く */
export const processChunk = async (
  env: JobEnv,
  { id, segment, chunk }: { id: string; segment: number; chunk: number },
): Promise<void> => {
  const job = await loadJob(env, id);
  if (!job) return;
  const rows = await chunkRows(env, job, segment, chunk);
  // 入力が無いときは失敗にする (やり直しを使い切ると dead letter のキューで行を error にする)
  if (!rows) throw new Error(`missing input ${id}/${segment}/${chunk}`);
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
  // 候補の 1 位の法人を逆引きして、郵便番号・丁目番地等・インボイスを引く
  const lookup = await openLookup(env);
  const companies = await Promise.all(
    answers.map((answer) => {
      const top = answer.candidates[0];
      return top ? lookup.company(top.legal_entity_number) : null;
    }),
  );
  let next = 0;
  const lines = rows.map((row, i) => {
    const at = inputs[i] ? next++ : -1;
    return csvLine([
      ...inputValues(job, row),
      ...resultValues(at < 0 ? null : answers[at], at < 0 ? null : companies[at]),
    ]);
  });
  await env.JOBS.put(chunkKey(id, segment, chunk), lines.join(""));
  await completeSegment(env, job, segment);
};

/**
 * dead letter のキューに移ったメッセージの行を、status を error にして置く (ジョブを終わらせるため)。
 * セグメントのメッセージは、チャンクのメッセージを積む前に失敗したときだけ、そのセグメントの行を error にする。
 * 積んだあと (ack の前に止まったときなど) は、チャンクのメッセージがそれぞれ結果か error を置くので何もしない
 * (error を置いたあとにチャンクの結果で書き換わり、done のジョブの結果が変わるのを防ぐ)
 */
export const failMessage = async (
  env: Pick<JobEnv, "JOBS">,
  message: JobMessage,
): Promise<void> => {
  const job = await loadJob(env, message.id);
  if (!job) return;
  if (message.kind === "segment" && (await env.JOBS.head(expandedKey(job.id, message.segment)))) {
    return;
  }
  const chunks =
    message.kind === "chunk"
      ? [message.chunk]
      : Array.from({ length: chunksOf(job, message.segment) }, (_, chunk) => chunk);
  // 入力のセグメントは、error にするチャンクがあるときに 1 回だけ読む (チャンクごとに丸ごと読み直さない)
  let input: Promise<string[][] | null> | undefined;
  for (const chunk of chunks) {
    const key = chunkKey(job.id, message.segment, chunk);
    // 先に正引きを終えたチャンクの結果は残す (チャンクのメッセージも、結果を置いたあとの連結で失敗したときは結果がある)
    if (await env.JOBS.head(key)) continue;
    // チャンクの入力があればそれを読み、無ければセグメントの入力を 1 回だけ読む
    const chunkInput = await chunkRows(env, job, message.segment, chunk);
    if (!chunkInput) input ??= segmentInput(env, job, message.segment);
    const segmentRowsInput = chunkInput ? null : await input;
    // 入力が無いときも、行の数だけ入力の列を空にした error の行を置く (結果の行の数を入力とそろえる)
    const count = Math.min(CHUNK_ROWS, segmentRows(job, message.segment) - chunk * CHUNK_ROWS);
    const rows =
      chunkInput ??
      (segmentRowsInput
        ? sliceChunk(segmentRowsInput, chunk)
        : Array.from({ length: count }, () => []));
    await env.JOBS.put(
      key,
      rows.map((row) => csvLine([...inputValues(job, row), ...ERROR_VALUES])).join(""),
    );
  }
  await completeSegment(env, job, message.segment);
};

/**
 * キューの consumer。セグメントはチャンクに展開し、チャンクは正引きする。失敗したメッセージはやり直し、
 * 試行回数 (cloudflare.config.ts の maxRetries) を使い切ると dead letter のキューに移る。
 * dead letter のキューの consumer は、その行を error にする
 */
export const consumeJobs = async (batch: MessageBatch<JobMessage>, env: JobEnv): Promise<void> => {
  for (const message of batch.messages) {
    try {
      const body = message.body;
      if (batch.queue === DEAD_LETTER_QUEUE) await failMessage(env, body);
      else if (body.kind === "segment") {
        const job = await loadJob(env, body.id);
        if (job) await expandSegment(env, job, body.segment);
      } else await processChunk(env, body);
      message.ack();
    } catch (e) {
      console.error(e);
      // dead letter のキューの処理は、R2 の一時的な失敗が収まるまで間を空けてやり直す (cloudflare.config.ts の maxRetries)
      message.retry(batch.queue === DEAD_LETTER_QUEUE ? { delaySeconds: 60 } : undefined);
    }
  }
};

/** 結果の CSV。見出しのあとに結果のセグメントを順に連結する。Excel で開けるよう先頭に BOM を付ける */
export const resultStream = (env: Pick<JobEnv, "JOBS">, job: Job): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let segment = -1;
  return new ReadableStream({
    async pull(controller) {
      if (segment < 0) {
        controller.enqueue(encoder.encode(`\uFEFF${csvLine([...job.header, ...RESULT_COLUMNS])}`));
      } else if (segment < job.segment_rows.length) {
        const object = await env.JOBS.get(resultKey(job.id, segment));
        if (!object) {
          controller.error(new Error(`missing segment ${segment}`));
          return;
        }
        controller.enqueue(new Uint8Array(await object.arrayBuffer()));
      } else {
        controller.close();
        return;
      }
      segment += 1;
    },
  });
};

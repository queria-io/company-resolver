// 大きな CSV の照合 (/v1/jobs)。1 回の要求と 1 回のキューの処理で R2 とキューを呼ぶ回数を抑えるため、2 段に分割する。
// - 受け付け: CSV を SEGMENT_ROWS 行のセグメントに分割して R2 に置き、セグメントごとのメッセージをキューに積む
// - セグメントのメッセージ: CHUNK_ROWS 行のチャンクのメッセージに展開してキューに積む
// - チャンクのメッセージ: 正引きして結果のチャンクを R2 に置き、セグメントのチャンクがそろえば結果のセグメントに連結する
// 処理に失敗し続けたメッセージは dead letter のキューに移り、その行を status error にして結果を置く (ジョブを必ず終わらせる)。
// 結果は結果のセグメントを順に連結して返す
import {
  type AssetLog,
  type Files,
  type IndexEnv,
  indexFiles,
  loadIndex,
  database,
} from "./assets";
import { HOUJIN_ATTRIBUTION, INVOICE_ATTRIBUTION, type Source, sourceOf } from "./attribution";
import { expiresAt } from "./retention";
import { CsvError, csvLine, parseCsv } from "./csv";
import { type AddressKind, type Answer, forwardMany, loadCities } from "./forward";
import { type Company, reverse } from "./reverse";
import { osakaAttribution, operatorAttribution } from "./site-operator";
import { operatorCalendar } from "./operator-assets";
import { validSiteHeader, siteLines, emptySite, SITE_COLUMNS } from "./site-csv";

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
export { RETENTION_DAYS } from "./retention";
/** dead letter のキューの名前 (cloudflare.config.ts) */
export const DEAD_LETTER_QUEUE = "company-resolver-jobs-dlq";
/** name の文字数の上限 (/v1/forward と同じ) */
const MAX_NAME_LENGTH = 200;
const MAX_ADDRESS_LENGTH = 200;

export type JobEnv = IndexEnv & { JOBS: R2Bucket; JOB_QUEUE: Queue<JobMessage> };
export type JobMessage = { generation?: number } & (
  | { kind: "segment"; id: string; segment: number }
  | { kind: "chunk"; id: string; segment: number; chunk: number }
);

export type Job = {
  /** 受付時に出力形式を固定する。変更前に受け付けたジョブにはこの項目がない。 */
  separate_candidates?: true;
  id: string;
  created_at: string;
  rows: number;
  /** 保存入力は共用し、再実行ごとに出力とメッセージを分ける。未指定は初回。 */
  generation?: number;
  pendingDispatch?: string;
  /** この実行で固定した正引きの索引のバージョン */
  version: string | null;
  revision?: string;
  restartRequired?: true;
  /** セグメントごとの行数 */
  segment_rows: number[];
  /** 入力の CSV の見出し */
  header: string[];
  operator_version?: string;
  operator_credits?: string[];
  name_column: string;
  address_column: string | null;
  /** 住所の種類。すべての行に効く。未指定なら無い */
  address_kind?: AddressKind;
};

/** 結果の CSV で、入力の列の後ろに追加する列 */
const ORIGINAL_COLUMNS = [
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
  "legal_entity_status",
  "close_date",
  "successor_legal_entity_number",
] as const;
const COMPANY_COLUMNS = ORIGINAL_COLUMNS.filter(
  (column) => column !== "status" && column !== "same_name_count",
);
const RESULT_COLUMNS = [...ORIGINAL_COLUMNS, ...COMPANY_COLUMNS.map((name) => `candidate_${name}`)];
const resultColumns = (job: Job) => (job.separate_candidates ? RESULT_COLUMNS : ORIGINAL_COLUMNS);

const MAX_RESTARTS = 3;
const runId = (job: Job) => (job.generation ? `${job.id}/runs/${job.generation}` : job.id);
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
  operatorVersion?: string;
  operatorCredits?: string[];
  nameColumn: string;
  addressColumn?: string;
  addressKind?: AddressKind;
  limit?: () => Promise<boolean>;
  /** 正引きの索引のバージョン (応答の source.version) */
  version?: string | null;
  revision?: string;
};

/**
 * CSV を読み、SEGMENT_ROWS 行・SEGMENT_BYTES までのセグメントに分割して R2 に置き、キューに積む。受け付けなかった入力は今回の書き込み分だけ削除する
 */
export const createJob = async (
  env: JobEnv,
  body: ReadableStream<Uint8Array>,
  options: CreateOptions,
): Promise<Job | JobError> => {
  const written: string[] = [];
  let accepted = false;
  try {
    const result = await readJob(env, body, options, written);
    accepted = !("error" in result);
    return result;
  } catch (e) {
    if (e instanceof CsvError) {
      return { error: e.message, status: e instanceof BodyTooLargeError ? 413 : 400 };
    }
    throw e;
  } finally {
    if (!accepted && written.length) {
      // 最大 MAX_SEGMENTS + 1 件。書き込みの応答が失われたキーも削除対象に含める。
      try {
        await env.JOBS.delete(written);
      } catch {
        console.error("CSV job cleanup failed. Check the R2 lifecycle rules.");
      }
    }
  }
};

const readJob = async (
  env: JobEnv,
  body: ReadableStream<Uint8Array>,
  {
    encoding,
    operatorVersion,
    operatorCredits,
    nameColumn,
    addressColumn,
    addressKind,
    limit,
    version = null,
    revision,
  }: CreateOptions,
  written: string[],
): Promise<Job | JobError> => {
  const invalid = (error: string): JobError => ({ error, status: 400 });
  const id = crypto.randomUUID();
  const rows = parseCsv(decode(body, encoding));
  const first = await rows.next();
  if (first.done) return invalid("The CSV is empty");
  const header = first.value;
  if (operatorVersion && !validSiteHeader(header, nameColumn, addressColumn ?? "address"))
    return invalid(
      "Site jobs require unique name, address, service_code, establishment_number and as_of columns without result columns",
    );
  const address = addressColumn ?? (header.includes("address") ? "address" : null);
  // 同じ見出しの先頭を選ぶと、依頼者の意図とは別の企業名や住所で照合してしまう。
  const unique = (column: string) =>
    column.trim() !== "" && header.filter((name) => name === column).length === 1;
  if (!unique(nameColumn)) return invalid("The name column must have a unique, non-empty header");
  if (address !== null && (!unique(address) || address === nameColumn)) {
    return invalid(
      "The address column must have a unique, non-empty header distinct from the name column",
    );
  }
  if (limit && !(await limit())) {
    return { error: "Too many jobs. Wait a little and call again", status: 429 };
  }
  let count = 0;
  let segment: string[][] = [];
  let bytes = 0;
  const segmentRows: number[] = [];
  const flush = async () => {
    if (segmentRows.length >= MAX_SEGMENTS) {
      throw new BodyTooLargeError(`The CSV is too large (at most ${MAX_SEGMENTS} segments)`);
    }
    const key = inputKey(id, segmentRows.length);
    written.push(key);
    await env.JOBS.put(key, JSON.stringify(segment));
    segmentRows.push(segment.length);
    segment = [];
    bytes = 0;
  };
  for await (const row of rows) {
    // 空の行 (末尾の改行など) は数えない。列が 1 つの CSV では空の行も企業名が空の行として残す (結果の行を入力とそろえる)
    if (header.length > 1 && row.length === 1 && row[0] === "") continue;
    count += 1;
    if (count > MAX_ROWS) return invalid(`A job takes at most ${MAX_ROWS} rows`);
    if (row.length > header.length)
      return invalid(`Data row ${count} has more fields than the header`);
    const size = JSON.stringify(row).length + 1;
    if (segment.length > 0 && bytes + size > SEGMENT_BYTES) await flush();
    segment.push(row);
    bytes += size;
    if (segment.length === SEGMENT_ROWS) await flush();
  }
  if (segment.length > 0) await flush();
  if (count === 0) return invalid("The CSV has no rows to match");
  const job: Job = {
    separate_candidates: true,
    id,
    operator_version: operatorVersion,
    operator_credits: operatorCredits,
    created_at: new Date().toISOString(),
    rows: count,
    version,
    revision,
    segment_rows: segmentRows,
    header,
    name_column: nameColumn,
    address_column: address,
    address_kind: addressKind,
  };
  // キューの処理は job.json を読むので先に置く。
  written.push(jobKey(id));
  await env.JOBS.put(jobKey(id), JSON.stringify(job));
  await enqueueSegments(env, job);
  return job;
};

async function enqueueSegments(env: JobEnv, job: Job) {
  // sendBatch は 1 回 100 件まで。セグメントは 113 個までなので 2 回までで積める
  const messages = job.segment_rows.map((_, segment) => ({
    body: { kind: "segment" as const, id: job.id, generation: job.generation, segment },
  }));
  for (let i = 0; i < messages.length; i += 100) {
    await env.JOB_QUEUE.sendBatch(messages.slice(i, i + 100));
  }
}

async function readSnapshot(env: Pick<JobEnv, "JOBS">, id: string) {
  const object = await env.JOBS.get(jobKey(id));
  if (!object) return null;
  const job = (await object.json()) as Job;
  return Date.now() < expiresAt(job.created_at) ? { job, etag: object.etag } : null;
}

export const loadJob = async (env: Pick<JobEnv, "JOBS">, id: string) =>
  (await readSnapshot(env, id))?.job ?? null;

type Snapshot = NonNullable<Awaited<ReturnType<typeof readSnapshot>>>;
type Task = { id: string; generation?: number; segment: number; chunk?: number };
const taskKey = (t: Task) => [t.generation ?? 0, t.segment, t.chunk ?? "segment"].join("/");

// 版の切替とキュー送信の間で止まったら、起点のメッセージの再配達で送信を完了する。
async function dispatch(env: JobEnv, { job, etag }: Snapshot) {
  await enqueueSegments(env, job);
  await env.JOBS.put(jobKey(job.id), JSON.stringify({ ...job, pendingDispatch: undefined }), {
    onlyIf: { etagMatches: etag },
  });
}

async function activeRun(env: JobEnv, task: Task) {
  const snapshot = await readSnapshot(env, task.id);
  if (!snapshot || snapshot.job.restartRequired) return null;
  const { job } = snapshot;
  if (job.pendingDispatch === taskKey(task)) {
    await dispatch(env, snapshot);
    return null;
  }
  return (task.generation ?? 0) === (job.generation ?? 0) ? snapshot : null;
}

/** prefix の下のオブジェクトとその版 */
const listObjects = async (env: Pick<JobEnv, "JOBS">, prefix: string): Promise<R2Object[]> => {
  const keys: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.JOBS.list({ prefix, cursor, include: ["customMetadata"] });
    keys.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
};

export type JobStatus = {
  id: string;
  status: "running" | "done" | "restart_required";
  rows: number;
  /** 照合を終えた行の数 (セグメントの単位で数える) */
  processed_rows: number;
  created_at: string;
  expires_at: string;
  source: Source;
};

// 古い結果や error の行だけのチャンクには版の記録がない。受け付けた版から推測しない。
function reverseVersionOf(job: Job, parts: { customMetadata?: Record<string, string> }[]) {
  let version: string | undefined;
  for (const part of parts) {
    const used = part.customMetadata?.reverse_version;
    if (!used) continue;
    if (used !== job.version) throw Error("job and reverse versions differ");
    version = used;
  }
  return version;
}

export const jobStatus = async (env: Pick<JobEnv, "JOBS">, job: Job): Promise<JobStatus> => {
  const results = await listObjects(env, resultPrefix(runId(job)));
  const reverseVersion = reverseVersionOf(job, results);
  const done = results.map(({ key }) =>
    Number(key.slice(resultPrefix(runId(job)).length, -".csv".length)),
  );
  return {
    id: job.id,
    status: job.restartRequired
      ? "restart_required"
      : done.length >= job.segment_rows.length
        ? "done"
        : "running",
    rows: job.rows,
    processed_rows: done.reduce((sum, segment) => sum + segmentRows(job, segment), 0),
    created_at: job.created_at,
    expires_at: new Date(expiresAt(job.created_at)).toISOString(),
    source: {
      ...sourceOf(job.version ?? null, [HOUJIN_ATTRIBUTION, INVOICE_ATTRIBUTION]),
      ...(job.operator_version && {
        operator_version: job.operator_version,
        attribution: [
          HOUJIN_ATTRIBUTION,
          operatorAttribution("65"),
          operatorAttribution("110"),
          ...(job.operator_credits?.length ? job.operator_credits : [osakaAttribution]),
        ].join(" / "),
      }),
      ...(reverseVersion && { reverse_version: reverseVersion }),
    },
  };
};

/** 照合しなかった行や失敗した行には status だけを入れる。 */
const emptyValues = (job: Job, status: "invalid" | "error") =>
  resultColumns(job).map((column) => (column === "status" ? status : null));

const resultValues = (
  job: Job,
  answer: Answer | null,
  company: Company | null,
): (string | number | null)[] => {
  if (!answer) return emptyValues(job, "invalid");
  const top = answer.results[0];
  const fields = {
    legal_entity_number: top?.legal_entity_number ?? null,
    resolved_name: top?.name ?? null,
    postal_code: company?.postal_code ?? null,
    prefecture: top?.prefecture ?? null,
    city: top?.city ?? null,
    street_number: company?.street_number ?? null,
    local_government_code: top?.local_government_code ?? null,
    name_evidence: top?.evidence.name ?? null,
    invoice_registration_number: company?.invoice?.registration_number ?? null,
    invoice_status: company?.invoice?.status ?? null,
    legal_entity_status: top?.status ?? null,
    close_date: top?.close_date ?? null,
    successor_legal_entity_number: top?.successor_legal_entity_number ?? null,
  };
  // 旧ジョブは処理済みのチャンクと列数・意味をそろえる。
  const confirmed = !job.separate_candidates || answer.status === "matched";
  const values = ORIGINAL_COLUMNS.map((column) => {
    if (column === "status" || column === "same_name_count") return answer[column];
    return confirmed ? fields[column] : null;
  });
  if (job.separate_candidates) {
    const candidate = answer.status === "ambiguous" || answer.status === "candidates";
    for (const column of COMPANY_COLUMNS) values.push(candidate ? fields[column] : null);
  }
  return values;
};

/** 列の数を見出しにそろえる (足りない列は空。見出しを超える列があり得るのは旧ジョブのみ) */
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
  const input = await env.JOBS.get(chunkInputKey(runId(job), segment, chunk));
  return input ? ((await input.json()) as string[][]) : null;
};

/**
 * セグメントのメッセージを展開する。セグメントの入力を 1 回だけ読んでチャンクの入力に分けて置き、
 * チャンクのメッセージを積んでから、積んだ印を置く。やり直しても同じものを置き、同じメッセージを積む
 */
export const expandSegment = async (env: JobEnv, job: Job, segment: number): Promise<void> => {
  if (job.restartRequired) return;
  const rows = await segmentInput(env, job, segment);
  if (!rows) throw new Error(`missing input ${job.id}/${segment}`);
  const chunks = chunksOf(job, segment);
  await Promise.all(
    Array.from({ length: chunks }, (_, chunk) =>
      env.JOBS.put(
        chunkInputKey(runId(job), segment, chunk),
        JSON.stringify(sliceChunk(rows, chunk)),
      ),
    ),
  );
  await env.JOB_QUEUE.sendBatch(
    Array.from({ length: chunks }, (_, chunk) => ({
      body: { kind: "chunk" as const, id: job.id, generation: job.generation, segment, chunk },
    })),
  );
  await env.JOBS.put(expandedKey(runId(job), segment), "");
};

/**
 * セグメントのチャンクの結果がそろっていれば、順に連結して結果のセグメントを置く。
 * 最後の 2 つのチャンクが同時に終わって 2 回置いても、中身は同じ
 */
const completeSegment = async (env: Pick<JobEnv, "JOBS">, job: Job, segment: number) => {
  const chunks = chunksOf(job, segment);
  if ((await listObjects(env, chunkPrefix(runId(job), segment))).length < chunks) return;
  const parts = await Promise.all(
    Array.from({ length: chunks }, async (_, chunk) => {
      const object = await env.JOBS.get(chunkKey(runId(job), segment, chunk));
      if (!object) throw new Error(`missing chunk ${segment}/${chunk}`);
      return { text: await object.text(), customMetadata: object.customMetadata };
    }),
  );
  const version = reverseVersionOf(job, parts);
  await env.JOBS.put(resultKey(runId(job), segment), parts.map((p) => p.text).join(""), {
    customMetadata: version ? { reverse_version: version } : {},
  });
};

/**
 * ジョブの照合に使う目録。索引が R2 にあるときは、この isolate が前のバージョンを覚えていることがあるので、
 * ジョブのバージョンと違えば使用中のものを確かめ直す (古い isolate がジョブをやり直させないため)
 */
async function manifestFor(files: Files, job: Job) {
  const manifest = await loadIndex(files);
  return manifest.revision === job.revision ? manifest : loadIndex(files, { latest: true });
}

// 一時的な読取失敗と区別し、別のバージョンで残りだけを処理したり、DLQ で error 行にしない。
async function restartIfChanged(
  env: JobEnv,
  { job, etag }: Snapshot,
  manifest: Awaited<ReturnType<typeof loadIndex>>,
  segment: number,
  chunk?: number,
  deadLetter = false,
) {
  // 再試行後の失敗行は台帳を参照しない。台帳の障害中も元のバージョンで error を記録する。
  let operatorCredits = job.operator_credits;
  const operatorVersion = job.operator_version
    ? await operatorCalendar(env).then(
        (c) => {
          operatorCredits = c.credits;
          return c.version;
        },
        (error) => {
          if (!deadLetter) throw error;
          return job.operator_version;
        },
      )
    : undefined;
  if (
    job.operator_version === operatorVersion &&
    job.version &&
    job.revision &&
    job.version === manifest.sourceVersion &&
    job.revision === manifest.revision
  )
    return false;
  // 既に処理したメッセージの再配達で、完了済みのジョブを取り消さない。
  if (await env.JOBS.head(resultKey(runId(job), segment))) return true;
  if (chunk !== undefined && (await env.JOBS.head(chunkKey(runId(job), segment, chunk)))) {
    await completeSegment(env, job, segment);
    return true;
  }
  if (!manifest.sourceVersion || !manifest.revision) throw Error("missing bundled snapshot");
  const generation = job.generation ?? 0;
  const next: Job =
    generation >= MAX_RESTARTS
      ? { ...job, restartRequired: true, pendingDispatch: undefined }
      : {
          ...job,
          operator_version: operatorVersion,
          operator_credits: operatorCredits,
          generation: generation + 1,
          version: manifest.sourceVersion,
          revision: manifest.revision,
          pendingDispatch: taskKey({ id: job.id, generation, segment, chunk }),
        };
  const saved = await env.JOBS.put(jobKey(job.id), JSON.stringify(next), {
    onlyIf: { etagMatches: etag },
  });
  if (!saved) {
    // 送信済みの印だけが変わった場合はこのチャンクを捨てない。
    const current = await loadJob(env, job.id);
    if (current && !current.restartRequired && (current.generation ?? 0) === generation)
      throw Error("retry after dispatch");
    return true;
  }
  if (!next.restartRequired) await dispatch(env, { job: next, etag: saved.etag });
  return true;
}

/** 1 つのチャンクを正引きし、結果のチャンクを R2 に置く。同じチャンクを 2 回処理しても同じ結果を置く */
export const processChunk = async (env: JobEnv, task: Task & { chunk: number }): Promise<void> => {
  const snapshot = await activeRun(env, task);
  if (!snapshot) return;
  const { job } = snapshot;
  const { id, segment, chunk } = task;
  const files = indexFiles(env);
  const manifest = await manifestFor(files, job);
  if (await restartIfChanged(env, snapshot, manifest, segment, chunk)) return;
  const rows = await chunkRows(env, job, segment, chunk);
  // 入力が無いときは失敗にする (やり直しを使い切ると dead letter のキューで行を error にする)
  if (!rows) throw new Error(`missing input ${id}/${segment}/${chunk}`);
  if (job.operator_version) {
    const read = await database(files, { reads: 0, bytes: 0 }, manifest);
    const cities = await loadCities(read);
    const lines = await siteLines(env, job, job.operator_version, rows, (inputs) =>
      forwardMany(read, cities, inputs),
    );
    await env.JOBS.put(chunkKey(runId(job), segment, chunk), lines.join(""));
    await completeSegment(env, job, segment);
    return;
  }
  const nameAt = job.header.indexOf(job.name_column);
  const addressAt = job.address_column === null ? -1 : job.header.indexOf(job.address_column);
  const inputs = rows.map((row) => {
    const name = (row[nameAt] ?? "").trim();
    const address = addressAt < 0 ? "" : (row[addressAt] ?? "").trim();
    const ok =
      name !== "" &&
      Array.from(name).length <= MAX_NAME_LENGTH &&
      Array.from(address).length <= MAX_ADDRESS_LENGTH;
    return ok
      ? { name, address: address || undefined, address_kind: job.address_kind, limit: 1 }
      : null;
  });
  const log: AssetLog = { reads: 0, bytes: 0 };
  const read = await database(files, log, manifest);
  const valid = inputs.flatMap((input) => (input ? [input] : []));
  const cities = await loadCities(read);
  const answers = await forwardMany(read, cities, valid);
  // 候補の 1 位の法人を逆引きして、郵便番号・丁目番地等・インボイスを引く
  const companies = await Promise.all(
    answers.map((answer) => {
      const top = answer.results[0];
      return top ? reverse(read, top.legal_entity_number) : null;
    }),
  );
  let next = 0;
  const lines = rows.map((row, i) => {
    const at = inputs[i] ? next++ : -1;
    return csvLine([
      ...inputValues(job, row),
      ...resultValues(job, at < 0 ? null : answers[at], at < 0 ? null : companies[at]),
    ]);
  });
  await env.JOBS.put(chunkKey(runId(job), segment, chunk), lines.join(""), {
    customMetadata: { reverse_version: manifest.sourceVersion },
  });
  await completeSegment(env, job, segment);
};

/**
 * dead letter のキューに移ったメッセージの行を、status を error にして置く (ジョブを終わらせるため)。
 * セグメントのメッセージは、チャンクのメッセージを積む前に失敗したときだけ、そのセグメントの行を error にする。
 * 積んだあと (ack の前に止まったときなど) は、チャンクのメッセージがそれぞれ結果か error を置くので何もしない
 * (error を置いたあとにチャンクの結果で書き換わり、done のジョブの結果が変わるのを防ぐ)
 */
export const failMessage = async (env: JobEnv, message: JobMessage): Promise<void> => {
  const snapshot = await activeRun(env, message);
  if (!snapshot) return;
  const { job } = snapshot;
  if (
    message.kind === "segment" &&
    (await env.JOBS.head(expandedKey(runId(job), message.segment)))
  ) {
    return;
  }
  if (
    await restartIfChanged(
      env,
      snapshot,
      await manifestFor(indexFiles(env), job),
      message.segment,
      message.kind === "chunk" ? message.chunk : undefined,
      true,
    )
  )
    return;
  const chunks =
    message.kind === "chunk"
      ? [message.chunk]
      : Array.from({ length: chunksOf(job, message.segment) }, (_, chunk) => chunk);
  // 入力のセグメントは、error にするチャンクがあるときに 1 回だけ読む (チャンクごとに丸ごと読み直さない)
  let input: Promise<string[][] | null> | undefined;
  for (const chunk of chunks) {
    const key = chunkKey(runId(job), message.segment, chunk);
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
    if (job.operator_version) {
      await env.JOBS.put(
        key,
        rows.map((row) => csvLine([...inputValues(job, row), ...emptySite("error")])).join(""),
      );
      continue;
    }
    await env.JOBS.put(
      key,
      rows.map((row) => csvLine([...inputValues(job, row), ...emptyValues(job, "error")])).join(""),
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
        const snapshot = await activeRun(env, body);
        if (snapshot) await expandSegment(env, snapshot.job, body.segment);
      } else await processChunk(env, body);
      message.ack();
    } catch {
      console.error("CSV job message failed", {
        attempts: message.attempts,
        kind: message.body?.kind,
      });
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
      if (segment < 0 && job.operator_version) {
        controller.enqueue(encoder.encode("\uFEFF" + csvLine([...job.header, ...SITE_COLUMNS])));
        segment++;
        return;
      }
      if (segment < 0) {
        controller.enqueue(
          encoder.encode(`\uFEFF${csvLine([...job.header, ...resultColumns(job)])}`),
        );
      } else if (segment < job.segment_rows.length) {
        const object = await env.JOBS.get(resultKey(runId(job), segment));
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

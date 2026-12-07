// 法人名寄せ API。正引きは企業名 (と住所) から法人番号の候補を、逆引きは法人番号から法人を、候補の検索は商号の
// 途中までの入力から前方一致する法人を返す。照合の規則は DESIGN.md
import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";

import { type AssetLog, assetFiles, loadVersion, rowReader } from "./assets";
import {
  EDINET_ATTRIBUTION,
  HOUJIN_ATTRIBUTION,
  INVOICE_ATTRIBUTION,
  SEC_ATTRIBUTION,
  sourceHeaders,
  sourceOf,
} from "./attribution";
import { autocomplete, MAX_LIMIT as MAX_SUGGESTIONS } from "./autocomplete";
import { forward, forwardMany, type Input, loadCities } from "./forward";
import {
  consumeJobs,
  createJob,
  isJobId,
  type JobMessage,
  jobSource,
  jobStatus,
  loadJob,
  MAX_BODY_BYTES as MAX_JOB_BODY_BYTES,
  resultStream,
} from "./jobs";
import { isCorporateNumber } from "./reverse";
import { COUNTRIES, normalizeCode } from "./securities";
import { type DataEnv, openLookup } from "./lookup";
import { DOCS_HTML, openapi } from "./openapi";
import { checkKey, type KeyCheckResult, type KeyService } from "./keys";

type KeyTier = Extract<KeyCheckResult, { ok: true }>["tier"];

/** DataEnv は逆引きの索引 (Parquet) の置き場 (src/lookup.ts) */
export type Env = DataEnv & {
  /** 正引きの索引。Worker と一緒にデプロイした静的アセット (scripts/build-data.mjs が public/data/ に置く) */
  ASSETS: Fetcher;
  /** API キーの照合と回数の上限 (src/keys.ts)。テストでは無い */
  KEYS?: KeyService;
  /** IP ごとの、まとめて照合する回数の上限。テストでは無い */
  BATCH_LIMITER?: RateLimit;
  /** 大きな CSV の照合 (/v1/jobs) の入力と結果の置き場 */
  JOBS: R2Bucket;
  /** 大きな CSV の照合のセグメントとチャンクを積むキュー */
  JOB_QUEUE: Queue<JobMessage>;
  /** IP ごとの、ジョブを作る回数の上限。テストでは無い */
  JOB_LIMITER?: RateLimit;
};

const MAX_LIMIT = 20;
/**
 * まとめて照合する問い合わせの数の上限。1 回の呼び出しの CPU 時間と、URL で渡すときの長さ (Cloudflare の
 * 上限は 16 KB) に収める
 */
const MAX_BATCH = 20;
/** name の文字数の上限。読む bigram のファイルと編集距離の計算は name の長さに比例するため、上限を置く */
const MAX_NAME_LENGTH = 200;
/** address の文字数の上限。住所から市区町村を探すのに、市区町村の数だけ address を走査するため */
const MAX_ADDRESS_LENGTH = 200;
/** /v1/forward/batch の本文の大きさの上限 (MAX_BATCH 件 × name と address の上限に余裕を足したもの) */
const MAX_BATCH_BODY_BYTES = 64 * 1024;

type AppEnv = { Bindings: Env; Variables: { tier: KeyTier } };

const app = new Hono<AppEnv>();

/** エラーの code。一度出したら意味を変えない */
export type ErrorCode =
  | "invalid_request"
  | "invalid_key"
  | "key_suspended"
  | "origin_not_allowed"
  | "pro_required"
  | "not_found"
  | "job_running"
  | "payload_too_large"
  | "rate_limited"
  | "internal";

const ERROR_STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  invalid_request: 400,
  invalid_key: 401,
  key_suspended: 403,
  origin_not_allowed: 403,
  pro_required: 403,
  not_found: 404,
  job_running: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal: 500,
};

/** エラーの応答。本文は {"error": {"code", "message"}} */
const fail = (c: Context, code: ErrorCode, message: string) =>
  c.json({ error: { code, message } }, ERROR_STATUS[code]);

const RATE_LIMITED = "呼び出しが多すぎます。少し待ってから呼んでください";

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    const code = (Object.keys(ERROR_STATUS) as ErrorCode[]).find(
      (k) => ERROR_STATUS[k] === err.status,
    );
    return fail(c, code ?? "invalid_request", err.message || "要求を処理できません");
  }
  console.error(err);
  return fail(c, "internal", "サーバーで問題が起きました");
});

app.notFound((c) => fail(c, "not_found", "パスが見つかりません"));

// ブラウザの DuckDB (Queria の resolve_company) からも呼ぶ
app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST"] }));

// DuckDB の read_json は GET の前に HEAD を送る。HEAD では照合せずに答え、索引を 2 回読まず、回数にも数えない
// (Hono は HEAD を GET の処理に回すので、元の要求のメソッドで見分ける)
const answerHead: MiddlewareHandler = async (c, next) =>
  c.req.raw.method === "HEAD" ? c.body(null, 200, { "content-type": "application/json" }) : next();
app.use("/v1/forward", answerHead);
app.use("/v1/forward/batch", answerHead);
app.use("/v1/autocomplete", answerHead);

// API キーと Origin を照合し、回数の上限を数える (src/keys.ts)。索引を読む前に断る
app.use("/v1/*", async (c, next) => {
  if (c.req.method === "OPTIONS") return next();
  const checked = await checkKey(c.env.KEYS, "company-resolver", c.req.raw);
  if (!checked.ok) {
    c.header("Cache-Control", "no-store");
    return fail(c, checked.code, checked.message);
  }
  c.set("tier", checked.tier);
  return next();
});

/** 問い合わせの検査。name は必須、limit は 1〜MAX_LIMIT に収める。誤りがあれば文言を返す */
const inputOf = (name: unknown, address: unknown, limit: unknown): Input | string => {
  if (typeof name !== "string" || name.trim() === "") return "name は必須です";
  if (Array.from(name.trim()).length > MAX_NAME_LENGTH) {
    return `name は ${MAX_NAME_LENGTH} 文字以内にしてください`;
  }
  if (address !== undefined && address !== null && typeof address !== "string") {
    return "address は文字列にしてください";
  }
  if (typeof address === "string" && Array.from(address.trim()).length > MAX_ADDRESS_LENGTH) {
    return `address は ${MAX_ADDRESS_LENGTH} 文字以内にしてください`;
  }
  return {
    name: name.trim(),
    address: address?.trim() || undefined,
    limit: Math.min(MAX_LIMIT, Math.max(1, Number(limit ?? 5) || 5)),
  };
};

/** 静的アセットの索引を読む口と、読んだファイルの数・量 */
const assets = (fetcher: Fetcher) => {
  const log: AssetLog = { reads: 0, bytes: 0 };
  const files = assetFiles(fetcher);
  return { read: rowReader(files, log), log, version: loadVersion(files) };
};

/** 正引きの索引で答えた結果の出典 */
const forwardSource = (version: string | null) => sourceOf(version, [HOUJIN_ATTRIBUTION]);

/** 索引のバージョンと、読んだファイルの数と量 (計測用) */
const assetHeaders = async (c: Context<AppEnv>, log: AssetLog, version: Promise<string | null>) => {
  c.header("X-Data-Version", (await version) ?? "");
  c.header("X-Asset-Reads", String(log.reads));
  c.header("X-Asset-Bytes", String(log.bytes));
};

app.get("/v1/forward", async (c) => {
  const input = inputOf(c.req.query("name"), c.req.query("address"), c.req.query("limit"));
  if (typeof input === "string") return fail(c, "invalid_request", input);
  const { read, log, version } = assets(c.env.ASSETS);
  const answer = await forward(read, await loadCities(read), input);
  await assetHeaders(c, log, version);
  return c.json({ ...answer, source: forwardSource(await version) });
});

// 入力の途中から前方一致する法人の候補。name は商号の途中まで (平仮名・片仮名のフリガナも引ける)、limit は 1〜20 (既定 10)
app.get("/v1/autocomplete", async (c) => {
  const name = c.req.query("name")?.trim() ?? "";
  if (name === "") return fail(c, "invalid_request", "name は必須です");
  if (Array.from(name).length > MAX_NAME_LENGTH) {
    return fail(c, "invalid_request", `name は ${MAX_NAME_LENGTH} 文字以内にしてください`);
  }
  const limit = Math.min(MAX_SUGGESTIONS, Math.max(1, Number(c.req.query("limit") ?? 10) || 10));
  const { read, log, version } = assets(c.env.ASSETS);
  const candidates = await autocomplete(read, await loadCities(read), name, limit);
  await assetHeaders(c, log, version);
  return c.json({
    candidates,
    source: sourceOf(await version, [HOUJIN_ATTRIBUTION, EDINET_ATTRIBUTION]),
  });
});

/** まとめて照合する。応答の results は queries と同じ順で、それぞれに入力 (input) を付ける */
const forwardBatch = async (c: Context<AppEnv>, queries: unknown) => {
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > MAX_BATCH) {
    return fail(c, "invalid_request", `1〜${MAX_BATCH} 件の問い合わせを渡してください`);
  }
  const inputs: Input[] = [];
  // 応答の input は渡された値のまま返す (呼んだ側が元の表と結合できるように)
  const echoes: { name: string; address: string | null }[] = [];
  for (const [i, q] of queries.entries()) {
    if (typeof q !== "object" || q === null) {
      return fail(c, "invalid_request", `queries[${i}]: 問い合わせはオブジェクトにしてください`);
    }
    const name = "name" in q ? q.name : undefined;
    const address = "address" in q ? q.address : undefined;
    const input = inputOf(name, address, "limit" in q ? q.limit : undefined);
    if (typeof input === "string") return fail(c, "invalid_request", `queries[${i}]: ${input}`);
    inputs.push(input);
    echoes.push({
      name: String(name),
      address: typeof address === "string" && address !== "" ? address : null,
    });
  }
  // 回数は索引を読む問い合わせだけ数える (誤りのある問い合わせで上限を使わせない)
  const ip = c.req.header("cf-connecting-ip");
  if (c.env.BATCH_LIMITER && ip && !(await c.env.BATCH_LIMITER.limit({ key: ip })).success) {
    return fail(c, "rate_limited", RATE_LIMITED);
  }
  const { read, log, version } = assets(c.env.ASSETS);
  const answers = await forwardMany(read, await loadCities(read), inputs);
  await assetHeaders(c, log, version);
  return c.json({
    results: answers.map((a, i) => ({ input: echoes[i], ...a })),
    source: forwardSource(await version),
  });
};

// 本文の queries に問い合わせの配列を渡す
app.post(
  "/v1/forward/batch",
  bodyLimit({
    maxSize: MAX_BATCH_BODY_BYTES,
    onError: (c) => fail(c, "payload_too_large", "本文が大きすぎます"),
  }),
  async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    return forwardBatch(
      c,
      typeof body === "object" && body !== null && "queries" in body ? body.queries : undefined,
    );
  },
);

// URL だけで呼ぶ口 (DuckDB の read_json など)。name を繰り返して渡す。address は渡すなら name と同じ数だけ
// 同じ順に繰り返す (無い社は空)。limit はすべての問い合わせに効く
app.get("/v1/forward/batch", async (c) => {
  const names = c.req.queries("name") ?? [];
  const addresses = c.req.queries("address");
  if (addresses && addresses.length !== names.length) {
    return fail(c, "invalid_request", "address は name と同じ数だけ渡してください");
  }
  const limit = c.req.query("limit");
  return forwardBatch(
    c,
    names.map((name, i) => ({ name, address: addresses?.[i], limit })),
  );
});

// 大きな CSV を非同期に照合する。本文に CSV (見出しの行が必要) を渡す。name_column (既定 name) が企業名、
// address_column (既定 address、無ければ住所なし) が住所の列。encoding は utf-8 (既定) か shift_jis
const JOB_ERROR_CODE = {
  400: "invalid_request",
  413: "payload_too_large",
  429: "rate_limited",
} as const satisfies Record<number, ErrorCode>;

app.post("/v1/jobs", async (c) => {
  // 大きな CSV の照合は Pro のキーだけ。照合しないとき (KEYS が無いテスト・手元) は通す
  if (c.env.KEYS && c.get("tier") !== "pro") {
    return fail(c, "pro_required", "CSV の一括照合は Pro の API キーで呼んでください");
  }
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_JOB_BODY_BYTES) return fail(c, "payload_too_large", "CSV が大きすぎます");
  const encoding = c.req.query("encoding") ?? "utf-8";
  if (!["utf-8", "shift_jis"].includes(encoding)) {
    return fail(c, "invalid_request", "encoding は utf-8 か shift_jis にしてください");
  }
  const body = c.req.raw.body;
  if (!body) return fail(c, "invalid_request", "本文に CSV を渡してください");
  const ip = c.req.header("cf-connecting-ip");
  const limiter = c.env.JOB_LIMITER;
  const job = await createJob(c.env, body, {
    encoding,
    nameColumn: c.req.query("name_column") ?? "name",
    addressColumn: c.req.query("address_column"),
    // 回数は見出しを確かめたあとに数える (列の名前の誤りで回数を使わない)
    limit: async () => !limiter || !ip || (await limiter.limit({ key: ip })).success,
    version: await loadVersion(assetFiles(c.env.ASSETS)),
  });
  if ("error" in job) return fail(c, JOB_ERROR_CODE[job.status], job.error);
  return c.json(await jobStatus(c.env, job), 202);
});

app.get("/v1/jobs/:id", async (c) => {
  const id = c.req.param("id");
  const job = isJobId(id) ? await loadJob(c.env, id) : null;
  if (!job) return fail(c, "not_found", "ジョブが見つかりません");
  return c.json(await jobStatus(c.env, job));
});

app.get("/v1/jobs/:id/result", async (c) => {
  const id = c.req.param("id");
  const job = isJobId(id) ? await loadJob(c.env, id) : null;
  if (!job) return fail(c, "not_found", "ジョブが見つかりません");
  if ((await jobStatus(c.env, job)).status !== "done") {
    return fail(c, "job_running", "照合が終わっていません");
  }
  return c.body(resultStream(c.env, job), 200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${id}.csv"`,
    ...sourceHeaders(jobSource(job)),
  });
});

/** 逆引きの索引を開く。読んだ回数と量をヘッダに出す (計測用) */
const openWithLog = async (c: Context<AppEnv>) => {
  const log = { reads: 0, bytes: 0 };
  const lookup = await openLookup(
    c.env,
    (bytes) => {
      log.reads += 1;
      log.bytes += bytes;
    },
    (p) => c.executionCtx.waitUntil(p),
  );
  const headers = () => {
    c.header("X-R2-Reads", String(log.reads));
    c.header("X-R2-Bytes", String(log.bytes));
  };
  return { lookup, headers };
};

app.get("/v1/reverse", async (c) => {
  const corporateNumber = c.req.query("corporate_number")?.trim() ?? "";
  if (!isCorporateNumber(corporateNumber)) {
    return fail(c, "invalid_request", "corporate_number に 13 桁の法人番号を渡してください");
  }
  const { lookup, headers } = await openWithLog(c);
  const company = await lookup.company(corporateNumber);
  headers();
  if (!company) return fail(c, "not_found", "法人番号が見つかりません");
  const attribution = [HOUJIN_ATTRIBUTION, ...(company.invoice ? [INVOICE_ATTRIBUTION] : [])];
  return c.json({ ...company, source: sourceOf(lookup.version, attribution) });
});

// 証券コード (日本、4 桁か 5 桁) かティッカー (米国) から会社の ID を引く。country は JP (既定) か US
// クラスの区切りを「/」で書いたティッカー (BRK/B) もパスに入るので、code は残りのパスをすべて取る
app.get("/v1/securities/:code{.+}", async (c) => {
  const asked = (c.req.query("country") ?? "JP").toUpperCase();
  const country = COUNTRIES.find((k) => k === asked);
  if (!country) return fail(c, "invalid_request", "country は JP か US にしてください");
  const code = normalizeCode(country, c.req.param("code"));
  if (!code) return fail(c, "invalid_request", "証券コードかティッカーの形が正しくありません");
  const { lookup, headers } = await openWithLog(c);
  const companies = await lookup.securities(country, code);
  headers();
  if (companies.length === 0) return fail(c, "not_found", "証券コードが見つかりません");
  const attribution = country === "US" ? [SEC_ATTRIBUTION] : [EDINET_ATTRIBUTION];
  return c.json({ code, country, companies, source: sourceOf(lookup.version, attribution) });
});

// 仕様書。/ は仕様書を見せる
app.get("/openapi.json", (c) => c.json(openapi, 200, { "Cache-Control": "public, max-age=3600" }));
app.get("/docs", (c) => c.html(DOCS_HTML, 200, { "Cache-Control": "public, max-age=3600" }));
app.get("/", (c) => c.redirect("/docs", 302));

export { app };

export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<JobMessage>, env: Env) => consumeJobs(batch, env),
} satisfies ExportedHandler<Env, JobMessage>;

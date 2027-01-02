import { matchSite, siteInput } from "./site-operator";
import { operatorCalendar, siteLookup } from "./operator-assets";
import { publishedFile } from "./published";
// 法人名寄せ API。正引きは企業名 (と住所) から法人番号の候補を、逆引きは法人番号から法人を、候補の検索は商号の
// 途中までの入力から前方一致する法人を返す。照合の規則は DESIGN.md
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { type ApiBindings, apiApp, fail, reject, rows, tierOf } from "./api/app";
import { ApiError, errorResponse } from "./api/errors";
import { rejectUnknown } from "./api/parameters";
import plan from "./layout-plan.json";
import { createProbe, type Plan, type Summary } from "./layout-probe";
import { type AssetLog, indexFiles, loadIndex, database } from "./assets";
import {
  EDINET_ATTRIBUTION,
  HOUJIN_ATTRIBUTION,
  INVOICE_ATTRIBUTION,
  SEC_ATTRIBUTION,
  sourceHeaders,
  sourceOf,
} from "./attribution";
import { autocomplete, MAX_LIMIT as MAX_SUGGESTIONS } from "./autocomplete";
import {
  ADDRESS_KINDS,
  type AddressKind,
  forward,
  forwardMany,
  type Input,
  loadCities,
  type QueryKind,
} from "./forward";
import {
  consumeJobs,
  createJob,
  isJobId,
  type JobMessage,
  jobStatus,
  loadJob,
  MAX_BODY_BYTES as MAX_JOB_BODY_BYTES,
  resultStream,
} from "./jobs";
import { isLegalEntityNumber, reverse } from "./reverse";
import { COUNTRIES, normalizeCode } from "./securities";
import { type DataEnv, openLookup } from "./lookup";
import { DOCS_HTML, openapi } from "./openapi";

/** DataEnv は証券コードの表 (Parquet) の置き場 (src/lookup.ts) */
export type Env = DataEnv &
  ApiBindings & {
    /** 正引きと逆引きの索引。Worker と一緒にデプロイした静的アセット (sdb build が public/data/ に置く) */
    ASSETS?: Fetcher;
    /** 正引きと逆引きの索引を置いた R2 (sdb deploy)。あれば ASSETS の代わりに読む */
    INDEX?: R2Bucket;
    SDB_PUBLISHED_TOKEN?: string;
    LAYOUT_METRICS?: AnalyticsEngineDataset;
    /** IP ごとの、まとめて照合する回数の上限。テストでは無い */
    BATCH_LIMITER?: RateLimit;
    /** 大きな CSV の照合 (/v1/jobs) の入力と結果の置き場 */
    JOBS: R2Bucket;
    /** 大きな CSV の照合のセグメントとチャンクを積むキュー */
    JOB_QUEUE: Queue<JobMessage>;
    /** IP ごとの、ジョブを作る回数の上限。テストでは無い */
    JOB_LIMITER?: RateLimit;
  };

const DEFAULT_LIMIT = 10;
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

type AppEnv = { Bindings: Env };

const app = apiApp<AppEnv>("company-resolver", undefined, {
  sessionPaths: ["/v1/autocomplete"],
  units: {
    "/v1/forward/batch": (body, query) => rows(body.queries ?? query.getAll("name"), MAX_BATCH),
  },
});
const forwardParams = ["name", "address", "address_kind", "limit"];

const RATE_LIMITED = "Too many calls. Wait a little and call again";

/** limit を 1〜max の整数として読む。無ければ既定。誤りは文言を返す */
const limitOf = (limit: unknown, max: number): number | string => {
  if (limit === undefined || limit === null || limit === "") return DEFAULT_LIMIT;
  // クエリの文字列は 10 進の整数だけを受ける (Number は true・[5]・0x5・1e1 なども読む)
  const n = typeof limit === "string" && /^\d+$/.test(limit.trim()) ? Number(limit) : limit;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max
    ? n
    : `limit must be an integer from 1 to ${max}`;
};

const isAddressKind = (kind: unknown): kind is AddressKind => ADDRESS_KINDS.some((k) => k === kind);

const ADDRESS_KIND_INVALID = `address_kind must be ${ADDRESS_KINDS.join(" or ")}`;

/** 問い合わせの検査。name は必須、limit は 1〜MAX_LIMIT。誤りがあれば文言を返す */
const inputOf = (
  name: unknown,
  address: unknown,
  addressKind: unknown,
  limit: unknown,
): Input | string => {
  if (typeof name !== "string" || name.trim() === "") return "name is required";
  if (Array.from(name.trim()).length > MAX_NAME_LENGTH) {
    return `name must be at most ${MAX_NAME_LENGTH} characters`;
  }
  if (address !== undefined && address !== null && typeof address !== "string") {
    return "address must be a string";
  }
  if (typeof address === "string" && Array.from(address.trim()).length > MAX_ADDRESS_LENGTH) {
    return `address must be at most ${MAX_ADDRESS_LENGTH} characters`;
  }
  // 無い・null・空は、住所の種類が分からないものとして読む (address と同じ)
  const kind = addressKind || undefined;
  if (kind !== undefined && !isAddressKind(kind)) return ADDRESS_KIND_INVALID;
  const n = limitOf(limit, MAX_LIMIT);
  if (typeof n === "string") return n;
  return {
    name: name.trim(),
    address: address?.trim() || undefined,
    address_kind: kind,
    limit: n,
  };
};

/** 索引を読む口と、読んだファイルの数・量 */
const probe = "revision" in plan ? createProbe(plan as Plan, () => {}) : undefined;
const assets = async (env: Env, kind?: "single" | "batch") => {
  const log: AssetLog = { reads: 0, bytes: 0 };
  const files = indexFiles(env);
  const manifest = await loadIndex(files);
  const sink = env.LAYOUT_METRICS;
  const active =
    kind && sink && manifest.revision === probe?.revision
      ? probe?.start(log, kind, manifest.revision)
      : undefined;
  const read = await database(files, log, manifest, active?.reader);
  return {
    read,
    log,
    version: manifest.sourceVersion,
    finish: () =>
      active?.finish((s: Summary) =>
        sink?.writeDataPoint({
          blobs: [s.revision, s.candidate, s.kind],
          doubles: [s.count, s.bytes, s.estimatedBytes, s.reads, s.estimatedReads],
        }),
      ),
  };
};
/** 正引きの索引で答えた結果の出典 */
const forwardSource = (version: string | null) => sourceOf(version, [HOUJIN_ATTRIBUTION]);

/** 読んだファイルの数と量 (計測用) */
const assetHeaders = (c: Context<AppEnv>, log: AssetLog) => {
  c.header("X-Asset-Reads", String(log.reads));
  c.header("X-Asset-Bytes", String(log.bytes));
};

/** 問い合わせの処理の種類をログに書く。入力した名前と住所、返した結果は書かない */
const logKind = (via: "single" | "batch") => (kind: QueryKind) =>
  console.log(JSON.stringify({ forward: true, via, ...kind }));

async function rateKey(ip: string) {
  const bytes = new TextEncoder().encode(
    "company-rate:" + Math.floor(Date.now() / 86400000) + ":" + ip,
  );
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

app.use("/v1/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.get("/v1/establishments/resolve", async (c) => {
  const params = new URL(c.req.url).searchParams;
  rejectUnknown(params, Object.keys(siteInput.shape));
  const parsed = siteInput.safeParse(c.req.query());
  if (!parsed.success || Object.keys(siteInput.shape).some((k) => params.getAll(k).length !== 1))
    return fail(
      "invalid_request",
      "Pass service_code, establishment_number, as_of (YYYY-MM-DD), name and address once each",
    );
  const calendar = await operatorCalendar(c.env);
  const lookup = await siteLookup(c.env, calendar, [parsed.data]);
  const { read, log, version, finish } = await assets(c.env, "single");
  const cities = await loadCities(read);
  const result = await matchSite(parsed.data, lookup, (input) => forward(read, cities, input));
  finish();
  assetHeaders(c, log);
  return c.json({ ...result, operator_version: calendar.version, version });
});

app.get("/v1/forward", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, forwardParams);
  const input = inputOf(
    c.req.query("name"),
    c.req.query("address"),
    c.req.query("address_kind"),
    c.req.query("limit"),
  );
  if (typeof input === "string") return fail("invalid_request", input);
  const { read, log, version, finish } = await assets(c.env, "single");
  const answer = await forward(read, await loadCities(read), input, undefined, logKind("single"));
  finish();
  assetHeaders(c, log);
  return c.json({ ...answer, source: forwardSource(version) });
});

// 入力の途中から前方一致する法人の候補。name は商号の途中まで (平仮名・片仮名のフリガナも引ける)、limit は 1〜20 (既定 10)
app.get("/v1/autocomplete", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, ["name", "limit", "session"]);
  const name = c.req.query("name")?.trim() ?? "";
  if (name === "") return fail("invalid_request", "name is required");
  if (Array.from(name).length > MAX_NAME_LENGTH) {
    return fail("invalid_request", `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  const limit = limitOf(c.req.query("limit"), MAX_SUGGESTIONS);
  if (typeof limit === "string") return fail("invalid_request", limit);
  const { read, log, version } = await assets(c.env);
  const results = await autocomplete(read, await loadCities(read), name, limit);
  assetHeaders(c, log);
  return c.json({
    results,
    source: sourceOf(version, [HOUJIN_ATTRIBUTION, EDINET_ATTRIBUTION]),
  });
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** まとめて照合する。応答の results は queries と同じ順で、単件と同じ応答を並べる */
const forwardBatch = async (c: Context<AppEnv>, queries: unknown) => {
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > MAX_BATCH) {
    return fail("invalid_request", `Pass 1 to ${MAX_BATCH} queries`);
  }
  const inputs: Input[] = [];
  for (const [i, q] of queries.entries()) {
    if (!isObject(q)) {
      return fail("invalid_request", `queries[${i}]: each query must be an object`);
    }
    rejectUnknown(q, forwardParams);
    const input = inputOf(q.name, q.address, q.address_kind, q.limit);
    if (typeof input === "string") return fail("invalid_request", `queries[${i}]: ${input}`);
    inputs.push(input);
  }
  // 回数は索引を読む問い合わせだけ数える (誤りのある問い合わせで上限を使わせない)
  const ip = c.req.header("cf-connecting-ip");
  if (
    c.env.BATCH_LIMITER &&
    ip &&
    !(await c.env.BATCH_LIMITER.limit({ key: await rateKey(ip) })).success
  ) {
    return fail("rate_limited", RATE_LIMITED);
  }
  const { read, log, version, finish } = await assets(c.env, "batch");
  const answers = await forwardMany(
    read,
    await loadCities(read),
    inputs,
    undefined,
    logKind("batch"),
  );
  finish();
  assetHeaders(c, log);
  const source = forwardSource(version);
  return c.json({ results: answers.map((answer) => ({ ...answer, source })), source });
};

// 本文の queries に問い合わせの配列を渡す
app.post(
  "/v1/forward/batch",
  bodyLimit({
    maxSize: MAX_BATCH_BODY_BYTES,
    onError: () => fail("payload_too_large", "The body is too large"),
  }),
  async (c) => {
    rejectUnknown(new URL(c.req.url).searchParams, []);
    const body: unknown = await c.req.json().catch(() => null);
    if (!isObject(body)) return fail("invalid_request", "Pass a JSON object");
    rejectUnknown(body, ["queries"]);
    return await forwardBatch(c, body.queries);
  },
);

// URL だけで呼ぶ口 (DuckDB の read_json など)。name を繰り返して渡す。address は渡すなら name と同じ数だけ
// 同じ順に繰り返す (無い社は空)。address_kind と limit はすべての問い合わせに効く
app.get("/v1/forward/batch", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, forwardParams);
  const names = c.req.queries("name") ?? [];
  const addresses = c.req.queries("address");
  if (addresses && addresses.length !== names.length) {
    return fail("invalid_request", "Pass as many address values as name values");
  }
  const address_kind = c.req.query("address_kind");
  const limit = c.req.query("limit");
  return forwardBatch(
    c,
    names.map((name, i) => ({ name, address: addresses?.[i], address_kind, limit })),
  );
});

// 大きな CSV を非同期に照合する。本文に CSV (見出しの行が必要) を渡す。name_column (既定 name) が企業名、
// address_column (既定 address、無ければ住所なし) が住所の列。address_kind はすべての行に効く。encoding は utf-8 (既定) か shift_jis
const JOB_ERROR_CODE = {
  400: "invalid_request",
  413: "payload_too_large",
  429: "rate_limited",
} as const;

app.use("/v1/jobs/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.post("/v1/jobs", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, [
    "encoding",
    "mode",
    "name_column",
    "address_column",
    "address_kind",
  ]);
  // 大きな CSV の照合は Pro のキーだけ。照合しないとき (KEYS が無いテスト・手元) は通す
  if (c.env.KEYS && tierOf(c) !== "pro") {
    return errorResponse(new ApiError("pro_required", "CSV jobs need a Pro API key", 403));
  }
  const mode = c.req.query("mode");
  if (
    mode !== undefined &&
    (mode !== "site" ||
      c.req.query("address_kind") !== undefined ||
      c.req.queries("mode")?.length !== 1)
  )
    return fail("invalid_request", "Use mode=site without address_kind");
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_JOB_BODY_BYTES) return fail("payload_too_large", "The CSV is too large");
  const encoding = c.req.query("encoding") ?? "utf-8";
  if (!["utf-8", "shift_jis"].includes(encoding)) {
    return fail("invalid_request", "encoding must be utf-8 or shift_jis");
  }
  const addressKind = c.req.query("address_kind") || undefined;
  if (addressKind !== undefined && !isAddressKind(addressKind)) {
    return fail("invalid_request", ADDRESS_KIND_INVALID);
  }
  const body = c.req.raw.body;
  if (!body) return fail("invalid_request", "Pass the CSV in the body");
  const ip = c.req.header("cf-connecting-ip");
  const limiter = c.env.JOB_LIMITER;
  const { sourceVersion: version, revision } = await loadIndex(indexFiles(c.env), { latest: true });
  const calendar = mode === "site" ? await operatorCalendar(c.env) : undefined;
  const job = await createJob(c.env, body, {
    encoding,
    operatorVersion: calendar?.version,
    operatorCredits: calendar?.credits,
    nameColumn: c.req.query("name_column") ?? "name",
    addressColumn: c.req.query("address_column"),
    addressKind,
    // 回数は見出しを確かめたあとに数える (列の名前の誤りで回数を使わない)
    limit: async () => !limiter || !ip || (await limiter.limit({ key: await rateKey(ip) })).success,
    version,
    revision,
  });
  if ("error" in job) return fail(JOB_ERROR_CODE[job.status], job.error);
  return c.json(await jobStatus(c.env, job), 202);
});

app.get("/v1/jobs/:id", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, []);
  const id = c.req.param("id");
  const job = isJobId(id) ? await loadJob(c.env, id) : null;
  if (!job) return fail("not_found", "No such job");
  return c.json(await jobStatus(c.env, job));
});

app.get("/v1/jobs/:id/result", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, []);
  const id = c.req.param("id");
  const job = isJobId(id) ? await loadJob(c.env, id) : null;
  if (!job) return fail("not_found", "No such job");
  const status = await jobStatus(c.env, job);
  if (status.status === "restart_required") {
    return errorResponse(
      new ApiError(
        "job_restart_required",
        "The index changed repeatedly. Automatic retries exhausted. Submit the entire CSV as a new job.",
        409,
      ),
    );
  }
  if (status.status !== "done") {
    return errorResponse(new ApiError("job_running", "The job has not finished", 409));
  }
  return c.body(resultStream(c.env, job), 200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${id}.csv"`,
    ...sourceHeaders(status.source),
  });
});

app.get("/v1/reverse", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, ["legal_entity_number"]);
  const legalEntityNumber = c.req.query("legal_entity_number")?.trim() ?? "";
  if (!isLegalEntityNumber(legalEntityNumber)) {
    return fail("invalid_request", "legal_entity_number must be a 13-digit legal entity number");
  }
  const { read, log, version } = await assets(c.env);
  const company = await reverse(read, legalEntityNumber);
  assetHeaders(c, log);
  if (!company) return fail("not_found", "No company has this legal entity number");
  const attribution = [HOUJIN_ATTRIBUTION, ...(company.invoice ? [INVOICE_ATTRIBUTION] : [])];
  return c.json({
    ...company,
    source: { ...sourceOf(version, attribution), reverse_version: version },
  });
});

// 証券コード (日本、4 桁か 5 桁) かティッカー (米国) から会社の ID を引く。country は JP (既定) か US
// クラスの区切りを「/」で書いたティッカー (BRK/B) もパスに入るので、code は残りのパスをすべて取る
app.get("/v1/securities/:code{.+}", async (c) => {
  rejectUnknown(new URL(c.req.url).searchParams, ["country"]);
  const asked = (c.req.query("country") ?? "JP").toUpperCase();
  const country = COUNTRIES.find((k) => k === asked);
  if (!country) return fail("invalid_request", "country must be JP or US");
  const code = normalizeCode(country, c.req.param("code"));
  if (!code) return fail("invalid_request", "The securities code or ticker is malformed");
  const log = { reads: 0, bytes: 0 };
  const lookup = await openLookup(
    c.env,
    (p) => c.executionCtx.waitUntil(p),
    (bytes) => {
      log.reads += 1;
      log.bytes += bytes;
    },
  );
  const companies = await lookup.securities(country, code);
  c.header("X-R2-Reads", String(log.reads));
  c.header("X-R2-Bytes", String(log.bytes));
  if (companies.length === 0) return fail("not_found", "No company has this code");
  const attribution = country === "US" ? [SEC_ATTRIBUTION] : [EDINET_ATTRIBUTION];
  return c.json({ code, country, companies, source: sourceOf(lookup.version, attribution) });
});

// 経路はあるが、メソッドが違う
for (const [path, allow] of [
  ["/v1/establishments/resolve", "GET"],
  ["/v1/forward", "GET"],
  ["/v1/forward/batch", "GET, POST"],
  ["/v1/autocomplete", "GET"],
  ["/v1/reverse", "GET"],
  ["/v1/securities/:code{.+}", "GET"],
  ["/v1/jobs", "POST"],
  ["/v1/jobs/:id", "GET"],
  ["/v1/jobs/:id/result", "GET"],
] as const) {
  app.all(path, () => reject("method_not_allowed", `Use ${allow}`, { Allow: allow }));
}

// 仕様書。/ は仕様書を見せる
app.get("/openapi.json", (c) => c.json(openapi, 200, { "Cache-Control": "public, max-age=3600" }));
app.get("/docs", (c) => c.html(DOCS_HTML, 200, { "Cache-Control": "public, max-age=3600" }));
app.get("/", (c) => c.redirect("/docs", 302));

export { app };

// DuckDB の read_json は GET の前に HEAD を送る。HEAD は照合せずに答え、索引を 2 回読まず、回数にも数えない
const HEAD_PATHS = new Set(["/v1/forward", "/v1/forward/batch", "/v1/autocomplete"]);
const answerHead = (request: Request) =>
  request.method === "HEAD" && HEAD_PATHS.has(new URL(request.url).pathname)
    ? new Response(null, {
        headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      })
    : null;

export default {
  fetch: (request, env, ctx) =>
    new URL(request.url).pathname.startsWith("/_sdb/")
      ? publishedFile(request, env)
      : (answerHead(request) ?? app.fetch(request, env, ctx)),
  queue: (batch: MessageBatch<JobMessage>, env: Env) => consumeJobs(batch, env),
} satisfies ExportedHandler<Env, JobMessage>;

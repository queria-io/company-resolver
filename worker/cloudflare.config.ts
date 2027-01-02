// Worker の設定。--mode で出し先を選ぶ
// - 指定なし (cf deploy・cf build は production、vitest は test): 本番 (company-resolver.queria.io)
// - stg: stg (company-resolver.stg.queria.io)。pnpm run deploy:stg
// - development: 手元の開発 (pnpm dev)。cf dev の既定
// - self-host: 自分の Cloudflare アカウントへのデプロイ (pnpm self-host)
// 正引きと逆引きの索引は pnpm build:data で public/data/ に置き、静的アセットとして一緒に出す。Worker が ASSETS から読む
// stg だけは、pnpm index:stg が R2 に置いた索引を INDEX から読む
import { bindings, defineConfig, triggers } from "cf/config";

const compatibilityDate = "2025-12-01";
const entrypoint = "src/index.ts";
const DATA_URL = bindings.text("https://data.queria.io/");
const DATA_SOURCE = bindings.text("datasets/queria/company_resolver/");
const ASSETS = bindings.assets();
// 静的アセットはまず Worker が受ける。外からは返さない
const assets = { runWorkerFirst: true };
// 呼び出しのログ (URL に検索の条件が入る) は残さない
const observability = {
  enabled: true,
  headSamplingRate: 1,
  redactQueryString: true,
  logs: { invocationLogs: false },
  issues: { enabled: true },
};

/**
 * 大きな CSV の照合のセグメント (1,000 行) とチャンク (20 行) のメッセージ。同じ Worker の queue で 1 つずつ処理する。
 * 3 回再試行しても失敗したメッセージは dead letter のキューに移り、その consumer が行を error にする (src/jobs.ts)
 */
const jobQueues = (queue: string, deadLetterQueue: string) => ({
  binding: bindings.queue({ name: queue }),
  triggers: [
    triggers.queue({ name: queue, maxBatchSize: 1, maxRetries: 3, deadLetterQueue }),
    // dead letter のキューの処理は 60 秒おきに 100 回までやり直す (R2 の一時的な失敗で結果が置かれないままにしない)
    triggers.queue({ name: deadLetterQueue, maxBatchSize: 1, maxRetries: 100 }),
  ],
});

/** IP ごとの回数の上限 (src/index.ts)。費用を守るためのもので、ふつうの使い方では当たらない高さ */
const rateLimits = (batchNamespace: string, jobNamespace: string) => ({
  // /v1/forward/batch の回数 (1 回に 20 件まで)。1 分 200 件までに抑える
  BATCH_LIMITER: bindings.rateLimit({
    namespace: batchNamespace,
    simple: { limit: 10, period: 60 },
  }),
  // /v1/jobs でジョブを作る回数 (1 回に 10 万行まで)
  JOB_LIMITER: bindings.rateLimit({ namespace: jobNamespace, simple: { limit: 2, period: 60 } }),
});

// 証券コードの表 (Parquet) は data.queria.io のデータセット queria/company_resolver を、data-gateway への
// サービスバインディングで読む。entrypoint の Internal は Queria の API の Worker 用の入口で、トークンなしで公開データを読める。
// 最新のバージョンを読む (src/source.ts)
const GATEWAY = bindings.worker({ worker: "queria-data-gateway", exportName: "Internal" });

// セルフホストと手元の開発は本番と同じ上限で、ジョブの R2 とキューの名前も同じ
const selfHostJobs = jobQueues("company-resolver-jobs", "company-resolver-jobs-dlq");
const selfHostJobBucket = bindings.r2({ name: "company-resolver-jobs" });

export default defineConfig(({ mode }) => {
  switch (mode) {
    // キーの照合は queria-api-keys-stg、/v1/jobs のバケットとキューは stg 専用。
    // データは本番と同じ data.queria.io の公開データセットを読むだけ。workers.dev と preview URL は出さない (入口は stg のドメインだけ)
    case "stg": {
      const jobs = jobQueues("company-resolver-jobs-stg", "company-resolver-jobs-dlq-stg");
      return {
        worker: {
          name: "queria-company-resolver-stg",
          compatibilityDate,
          entrypoint,
          workersDev: false,
          previewUrls: false,
          observability,
          domains: ["company-resolver.stg.queria.io"],
          triggers: jobs.triggers,
          env: {
            DATA_URL,
            DATA_SOURCE,
            INDEX: bindings.r2({ name: "company-resolver-index-stg" }),
            JOBS: bindings.r2({ name: "queria-company-resolver-jobs-stg" }),
            JOB_QUEUE: jobs.binding,
            GATEWAY,
            KEYS: bindings.worker({ worker: "queria-api-keys-stg" }),
            ...rateLimits("3012", "3013"),
          },
        },
      };
    }
    // 証券コードの表は data.queria.io を公開の URL から HTTP の Range で読む。開発では数 GB の写しを作らずに済ませるため。
    // 読むのは試した証券コードに要る範囲だけで、上限 (IP ごとに 1 分 300 回のファイルの読み) に当たらない。
    // API キーの照合 (KEYS) は置かない。ジョブの R2 とキューは cf dev が手元に作る
    case "development":
      return {
        worker: {
          name: "company-resolver",
          compatibilityDate,
          entrypoint,
          workersDev: true,
          assets,
          triggers: selfHostJobs.triggers,
          env: {
            DATA_URL,
            DATA_SOURCE,
            ASSETS,
            JOBS: selfHostJobBucket,
            JOB_QUEUE: selfHostJobs.binding,
            ...rateLimits("3002", "3003"),
          },
        },
      };
    // 証券コードの表は、自分の R2 バケット company-resolver-data を読む。pnpm mirror で data.queria.io から写す。
    // API キーの照合 (KEYS) は置かない。ジョブの R2 とキューは先に作っておく (README.md)
    case "self-host":
      return {
        worker: {
          name: "company-resolver",
          compatibilityDate,
          entrypoint,
          workersDev: true,
          assets,
          triggers: selfHostJobs.triggers,
          env: {
            DATA_SOURCE,
            ASSETS,
            DATA: bindings.r2({ name: "company-resolver-data" }),
            JOBS: selfHostJobBucket,
            JOB_QUEUE: selfHostJobs.binding,
            ...rateLimits("3002", "3003"),
          },
        },
      };
    case undefined:
    case "production":
    case "test": {
      const jobs = jobQueues("company-resolver-jobs", "company-resolver-jobs-dlq");
      return {
        worker: {
          name: "queria-company-resolver",
          compatibilityDate,
          entrypoint,
          // company-resolver.queria.io で出す。workers.dev は計測用に残す
          workersDev: true,
          observability,
          domains: ["company-resolver.queria.io"],
          assets,
          triggers: jobs.triggers,
          env: {
            DATA_URL,
            DATA_SOURCE,
            ASSETS,
            // 大きな CSV の照合 (/v1/jobs) の入力と結果。ライフサイクルの規則で 7 日後に消す (src/jobs.ts の RETENTION_DAYS)
            JOBS: bindings.r2({ name: "queria-company-resolver-jobs" }),
            JOB_QUEUE: jobs.binding,
            GATEWAY,
            // API キーの照合と回数の上限 (src/api/keys.ts)。queria.io の queria-api-keys
            KEYS: bindings.worker({ worker: "queria-api-keys" }),
            ...rateLimits("3002", "3003"),
          },
        },
      };
    }
    // 知らない mode (打ち間違い) で本番の Worker を出さない
    default:
      throw new Error(`Unknown mode: ${mode}`);
  }
});

// cloudflare:test の型に、この Worker のバインディングを与える
declare namespace Cloudflare {
  interface Env {
    ASSETS: Fetcher;
    DATA: R2Bucket;
    DATA_SOURCE: string;
    TEST_INDEX: R2Bucket;
    JOBS: R2Bucket;
    JOB_QUEUE: Queue<import("../src/jobs").JobMessage>;
  }
}

declare module "virtual:index-fixture" {
  /** test/fixture/ の Parquet と目録。キーは test/fixture/ からの相対パス */
  const files: Record<string, ArrayBuffer>;
  export default files;
}

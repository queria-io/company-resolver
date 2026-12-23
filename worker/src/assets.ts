import { search } from "./sdb.generated.ts";
import { createTableClient, loadManifest, type Manifest } from "static-db-builder/client";
import type { Layout, open } from "static-db-builder/reader";

const { destination } = search;

/** Parquet の表の分け方。目録のうち、SDB の Parquet エンジンが書いた部分 */
export const layoutOf = (manifest: Manifest) => manifest.engines.parquet.metadata as Layout;

/** パスのファイルの中身。無ければ null */
export type Files = (path: string) => Promise<ArrayBuffer | null>;

/** 1 回の呼び出しで読んだファイルの数と量 */
export type AssetLog = {
  reads: number;
  bytes: number;
  measured?: { reads: number; bytes: number };
};

/** 静的アセットのバインディングから読む */
export const assetFiles =
  (assets: Fetcher): Files =>
  async (path) => {
    const res = await assets.fetch(new Request(`https://assets.local/${path}`));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${res.status} ${path}`);
    return res.arrayBuffer();
  };

export type IndexEnv = { ASSETS: Fetcher };

export const indexFiles = (env: IndexEnv): Files => assetFiles(env.ASSETS);

let cached: Manifest | undefined;
export async function loadIndex(files: Files): Promise<Manifest> {
  if (cached) return cached;
  return loadManifest(destination, files);
}
export async function database(
  files: Files,
  log: AssetLog,
  manifest?: Manifest,
  reader?: typeof open,
) {
  manifest ??= await loadIndex(files);
  const layout = layoutOf(manifest);
  const client = await createTableClient(
    { ...search, reader },
    {
      files,
      manifest,
      onRead(path, n) {
        log.reads++;
        log.bytes += n;
        if (
          log.measured &&
          ["exact_names_byName", "exact_names_byText_terms", "exact_names_byText_rare"].some(
            (name) => path.startsWith(layout.tables[name].path + "/"),
          )
        ) {
          log.measured.reads++;
          log.measured.bytes += n;
        }
      },
    },
  );
  cached = manifest;
  return client;
}
export type Client = Awaited<ReturnType<typeof database>>;

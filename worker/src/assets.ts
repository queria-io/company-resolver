import { search as bundled } from "./sdb.generated.ts";
import { search as stored } from "./sdb.r2.generated.ts";
import { loadManifest, type Manifest } from "static-db-builder/client";
import {
  createTableClient,
  type Layout,
  type open,
} from "static-db-builder/engine/parquet/internals";
import { setVersion } from "./per-version";

/** Parquet の表の分け方。目録のうち、SDB の Parquet エンジンが書いた部分 */
export const layoutOf = (manifest: Manifest) => manifest.engines.parquet.metadata as Layout;

/** パスのファイルの中身。無ければ null。range は、R2 のファイルの一部を読む */
export type Files = {
  (path: string): Promise<ArrayBuffer | null>;
  range?: (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
};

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

/** sdb deploy が R2 に置いた索引を読む */
export const bucketFiles = (bucket: R2Bucket): Files =>
  Object.assign(async (path: string) => (await bucket.get(path))?.arrayBuffer() ?? null, {
    async range(path: string, offset: number, length: number) {
      const file = await bucket.get(path, { range: { offset, length } });
      if (!file) throw new Error(`missing ${path}`);
      return file.arrayBuffer();
    },
  });

/** 正引きと逆引きの索引の置き場。INDEX (R2) があればそれを、無ければ ASSETS (静的アセット) を読む */
export type IndexEnv = { ASSETS?: Fetcher; INDEX?: R2Bucket };

export const indexFiles = ({ INDEX, ASSETS }: IndexEnv): Files => {
  if (INDEX) return bucketFiles(INDEX);
  if (!ASSETS) throw new Error("missing the binding ASSETS or INDEX");
  return assetFiles(ASSETS);
};

/** R2 の索引は Worker のデプロイと別に切り替わるので、使用中のバージョンをこの間隔で確かめる */
const MAX_AGE = 60_000;

let cached: { manifest: Manifest; at: number } | undefined;

/** 使用中のバージョンの目録。latest は、覚えているものを使わずに R2 で確かめる */
export async function loadIndex(files: Files, { latest = false } = {}): Promise<Manifest> {
  if (cached && !(files.range && (latest || Date.now() - cached.at > MAX_AGE)))
    return cached.manifest;
  const at = Date.now();
  const manifest = await loadManifest((files.range ? stored : bundled).destination, files);
  // 静的アセットの目録は、表を開けたあとに覚える (database)
  if (files.range) cached = { manifest, at };
  return manifest;
}
export async function database(
  files: Files,
  log: AssetLog,
  manifest?: Manifest,
  reader?: typeof open,
) {
  manifest ??= await loadIndex(files);
  const layout = layoutOf(manifest);
  const { indexes } = bundled;
  const { destination } = files.range ? stored : bundled;
  const client = await createTableClient(
    { indexes, destination, reader },
    {
      files,
      range: files.range,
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
  cached ??= { manifest, at: Date.now() };
  setVersion(client, manifest.revision);
  return client;
}
export type Client = Awaited<ReturnType<typeof database>>;

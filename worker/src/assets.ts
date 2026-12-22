import { search } from "./sdb.generated.ts";
import type { Target, open } from "static-db-builder";
import { createClient, loadManifest, type Manifest } from "static-db-builder/client";

const { destination } = search;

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

export type IndexEnv = { ASSETS: Fetcher; INDEX_BUCKET?: R2Bucket };

export function indexFiles(env: IndexEnv, target: Target = destination): Files {
  if (target.host === "workers-assets") return assetFiles(env.ASSETS);
  const bucket = env.INDEX_BUCKET;
  if (
    !bucket ||
    !("version" in target.pin) ||
    !target.path.split("/").includes(target.pin.version)
  ) {
    throw new Error("R2 requires INDEX_BUCKET and a versioned index path");
  }
  return async (path) => {
    const object = await bucket.get(path);
    return object ? object.arrayBuffer() : null;
  };
}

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
  const client = await createClient(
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
            (name) => path.startsWith(manifest.tables[name].path + "/"),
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

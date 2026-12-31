import {
  type DataFile,
  type Followed,
  follow,
  type OnRead,
  type Store,
  tableFiles,
  type Version,
} from "@queria-io/fdl-files";

/** プレフィックスの下を読む Store。本番は data.queria.io (httpStore)、テストは手元の R2 (r2Store) */
export type StoreAt = (prefix: string) => Store;

// 証券コードの表のファイルの置き場を引く (法人の索引は静的アセット。src/assets.ts)。置き場 (DATA_SOURCE) を受け取る。
//   - 「…/」: FDL のデータセット。最新のバージョンを読む
//   - 「….json」: 目録。{ "version": "…", "tables": { "reverse.securities": ["reverse/securities/a.parquet"] } }。
//     パスは目録からの相対。テストで使う

/** Worker が読むテーブル (スキーマ.テーブル)。dbt のモデル (models/) と同じ名前 */
export const TABLES = ["reverse.securities"] as const;
export type Table = (typeof TABLES)[number];

/** store の中のキーと、分かればファイルの大きさ (手元の目録はキーだけを書く) */
export type FileRef = Omit<DataFile, "rows" | "bytes"> & { rows?: number; bytes?: number };
/** store は置き場。tables のキーは store からのパス */
export type Index = { version: string; store: Store; tables: Record<Table, FileRef[]> };

type Manifest = { version: string; tables: Partial<Record<Table, string[]>> };

const getText = async (at: StoreAt, key: string): Promise<string> => {
  const text = await at("").text(key);
  if (text === null) throw new Error(`not found: ${key}`);
  return text;
};

const dirOf = (key: string) => key.slice(0, key.lastIndexOf("/") + 1);

const byTable = (pick: (t: Table) => FileRef[]): Record<Table, FileRef[]> =>
  Object.fromEntries(TABLES.map((t) => [t, pick(t)])) as Record<Table, FileRef[]>;

export const fromManifest = (at: StoreAt, key: string, m: Manifest): Index => ({
  version: m.version,
  store: at(dirOf(key)),
  tables: byTable((t) => (m.tables[t] ?? []).map((p) => ({ key: p }))),
});

/** FDL のバージョンの目録から、テーブルのファイルを引く。削除ファイルと列の改名は fdl-js が読む */
export const fromVersion = (at: StoreAt, root: string, version: Version): Index => ({
  version: version.commit,
  store: at(root),
  tables: byTable((t) => tableFiles(version, t) ?? []),
});

const manifests = new Map<string, Promise<Index>>();
const mains = new Map<string, Followed<Index>>();

export const loadIndex = async (
  at: StoreAt,
  source: string,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Index> => {
  if (source.endsWith(".json")) {
    let found = manifests.get(source);
    if (!found) {
      found = getText(at, source).then((t) => fromManifest(at, source, JSON.parse(t) as Manifest));
      found.catch(() => manifests.delete(source));
      manifests.set(source, found);
    }
    return found;
  }
  let followed = mains.get(source);
  if (!followed) {
    followed = follow(at(source), (v) => fromVersion(at, source, v), "latest", TABLES);
    mains.set(source, followed);
  }
  return (await followed(waitUntil)).value;
};

/** 大きさの分からないファイル (目録) の大きさ。索引を読み直すまで覚えておき、問い合わせのたびに HEAD しない */
const sizes = new WeakMap<Index, Map<string, number>>();

/** ファイルの大きさ。無ければ null。HEAD も R2 の読みとして onRead に数える */
export const sizeOf = async (
  index: Index,
  key: string,
  onRead?: OnRead,
): Promise<number | null> => {
  let known = sizes.get(index);
  if (!known) {
    known = new Map();
    sizes.set(index, known);
  }
  const hit = known.get(key);
  if (hit !== undefined) return hit;
  const t0 = Date.now();
  const size = await index.store.size(key);
  onRead?.(0, Date.now() - t0);
  if (size !== null) known.set(key, size);
  return size;
};

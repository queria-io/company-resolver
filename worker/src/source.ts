import {
  type DataFile,
  open,
  refreshing,
  type Store,
  tableFiles,
  type Version,
} from "@queria-io/fdl-js";

/** プレフィックスの下を読む Store。本番は data.queria.io (httpStore)、テストは手元の R2 (r2Store) */
export type StoreAt = (prefix: string) => Store;

// 逆引きの索引のファイルの置き場を引く (正引きの索引は静的アセット。src/assets.ts)。Worker が知るのは置き場 (DATA_SOURCE) だけにする。
//   - 「…/」: FDL のデータセット (Queria の company_resolver)。refs/heads/main が指すバージョンの
//     tables.json (テーブルごとのファイル一覧) から引く。毎月の Sync で main が進めば、デプロイなしで読む先が切り替わる
//   - 「….json」: 目録。{ "version": "…", "tables": { "reverse.company": ["reverse/company/shard=001/a.parquet"], … } }。
//     パスは目録からの相対。テストと、セルフホストで自分の Parquet を読ませるときに使う

/** Worker が読むテーブル (スキーマ.テーブル)。dbt のモデル (models/) と同じ名前 */
export const TABLES = ["reverse.company"] as const;
export type Table = (typeof TABLES)[number];

/** store の中のキーと、分かればファイルの大きさとフッターの長さ (目録はキーだけを書く) */
export type FileRef = Omit<DataFile, "rows" | "bytes"> & { bytes?: number };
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

/** FDL のバージョンの tables.json から、テーブルのファイルを引く。削除ファイルと列の改名は fdl-js が読む */
export const fromVersion = (at: StoreAt, root: string, version: Version): Index => ({
  version: version.record.id,
  store: at(root),
  tables: byTable((t) => tableFiles(version, t) ?? []),
});

const load = async (at: StoreAt, source: string): Promise<Index> => {
  if (source.endsWith(".json")) {
    return fromManifest(at, source, JSON.parse(await getText(at, source)) as Manifest);
  }
  return fromVersion(at, source, await open(at(source), "refs/heads/main"));
};

/** 読む先を覚えておく時間。Sync のあと、遅くともこれだけたてば新しいバージョンを読む */
const TTL_MS = 5 * 60 * 1000;
const loaders = new Map<string, () => Promise<Index>>();

/**
 * 置き場の索引のファイル一覧。問い合わせのたびに R2 を読まないよう、TTL_MS のあいだ覚えておく。
 * 読み直しに失敗したら前の一覧を使い続ける (refs を読めない一時の失敗で止めない)
 */
export const loadIndex = (at: StoreAt, source: string): Promise<Index> => {
  let loader = loaders.get(source);
  if (!loader) {
    loader = refreshing(() => load(at, source), TTL_MS, { onError: console.error });
    loaders.set(source, loader);
  }
  return loader();
};

/** テーブルのファイルのうち、パスの「shard=値/」が shard のもの */
export const shardFiles = (index: Index, table: Table, shard: string): FileRef[] =>
  index.tables[table].filter((f) => f.key.includes(`/shard=${shard}/`));

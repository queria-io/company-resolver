import {
  type DataFile,
  openRef,
  type Ref,
  type Store,
  tableFiles,
  type Version,
} from "@queria-io/fdl-js";

/** プレフィックスの下を読む Store。本番は data.queria.io (httpStore)、テストは手元の R2 (r2Store) */
export type StoreAt = (prefix: string) => Store;

// 逆引きの索引のファイルの置き場を引く (正引きの索引は静的アセット。src/assets.ts)。Worker が知るのは置き場 (DATA_SOURCE) だけにする。
//   - 「…/」: FDL のデータセット (Queria の company_resolver)。refs/heads/main が指すバージョンの
//     tables.json (テーブルごとのファイル一覧) から引く。毎月の Sync で main が進めば、デプロイなしで読む先が切り替わる
//   - 「….json」: 目録。{ "version": "…", "tables": { "reverse.companies": ["reverse/companies/shard=001/a.parquet"], … } }。
//     パスは目録からの相対。テストで使う

/** Worker が読むテーブル (スキーマ.テーブル)。dbt のモデル (models/) と同じ名前 */
export const TABLES = ["reverse.companies", "reverse.securities"] as const;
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

const manifests = new Map<string, Promise<Index>>();
const mains = new Map<string, { ref: Ref; last?: { id: string; index: Index } }>();

/**
 * 置き場の索引のファイル一覧。覚えている refs/heads/main のバージョンですぐ答え、refs は waitUntil で裏で読み直す。
 * Sync で main が進めば次の問い合わせから新しいバージョンを読み、読み直しに失敗したら前の一覧を使い続ける。
 * 目録 (….json) はテストで使い、中身は変わらないので isolate の中で 1 回だけ読む
 */
export const loadIndex = async (
  at: StoreAt,
  source: string,
  waitUntil: (p: Promise<unknown>) => void = () => {},
): Promise<Index> => {
  if (source.endsWith(".json")) {
    let found = manifests.get(source);
    if (!found) {
      const read = getText(at, source).then((t) =>
        fromManifest(at, source, JSON.parse(t) as Manifest),
      );
      read.catch(() => manifests.delete(source));
      manifests.set(source, read);
      found = read;
    }
    return found;
  }
  let entry = mains.get(source);
  if (!entry) {
    entry = { ref: openRef(at(source), "refs/heads/main") };
    mains.set(source, entry);
  }
  const main = entry;
  const v = await main.ref.current();
  waitUntil(main.ref.refresh().catch(console.error));
  if (main.last?.id === v.record.id) return main.last.index;
  const index = fromVersion(at, source, v);
  main.last = { id: v.record.id, index };
  return index;
};

/** テーブルのファイルのうち、パスの「shard=値/」が shard のもの */
export const shardFiles = (index: Index, table: Table, shard: string): FileRef[] =>
  index.tables[table].filter((f) => f.key.includes(`/shard=${shard}/`));

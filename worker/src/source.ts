import { type Followed, followMain } from "@queria-io/api-kit";
import { type DataFile, type Store, readVersion, tableFiles, type Version } from "@queria-io/fdl";

/** プレフィックスの下を読む Store。本番は data.queria.io (httpStore)、テストは手元の R2 (r2Store) */
export type StoreAt = (prefix: string) => Store;

// 逆引きの索引のファイルの置き場を引く (正引きの索引は静的アセット。src/assets.ts)。置き場 (DATA_SOURCE) と取得する版を受け取る。
//   - 「…/」: 法人番号からの逆引きには同梱の入力版を指定し、証券コードの検索だけ main を追う。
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

export type LookupSource =
  | { version: string }
  | { followMain: true; waitUntil: (p: Promise<unknown>) => void };
const manifests = new Map<string, Promise<Index>>();
const mains = new Map<string, Followed<Index>>();

/** 指定版は取り下げを見逃さないよう、問い合わせ・チャンクごとに readVersion で開く。 */
export const loadIndex = async (
  at: StoreAt,
  source: string,
  selection: LookupSource,
): Promise<Index> => {
  if ("version" in selection && !selection.version) throw Error("missing bundled version");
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
    const index = await found;
    if ("version" in selection && selection.version !== index.version)
      throw Error("reverse manifest version mismatch");
    return index;
  }
  if ("version" in selection) {
    const version = await readVersion(at(source), selection.version);
    if (!Object.hasOwn(version.files.tables, "reverse.companies"))
      throw Error("missing reverse.companies");
    return fromVersion(at, source, version);
  }
  let follow = mains.get(source);
  if (!follow) {
    const store = at(source);
    follow = followMain(store, (v) => fromVersion(at, source, v));
    mains.set(source, follow);
  }
  return (await follow(selection.waitUntil)).value;
};

/** テーブルのファイルのうち、パスの「shard=値/」が shard のもの */
export const shardFiles = (index: Index, table: Table, shard: string): FileRef[] =>
  index.tables[table].filter((f) => f.key.includes(`/shard=${shard}/`));

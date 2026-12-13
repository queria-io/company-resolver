// 商号の途中までの入力から、前方一致する法人の候補を返す。索引は models/forward/mart/autocomplete_*.sql の dbt のモデルを
// 静的アセットに置いたもの。入力が法人の多い接頭辞 (autocomplete_dense_prefixes) なら前もって並べた上位の候補 (autocomplete_top_candidates) を、
// そうでなければその接頭辞の行 (autocomplete_leaf_candidates) を 1 つのファイルから読んで並べる。
// 前方一致する法人が limit に足りなければ、正引きの近い商号の候補 (誤字・途中の一致・旧商号) で埋める
// (候補を出すことを、出した候補の正しさより優先する)
import { type RowReader } from "./assets";
import { type City, forward } from "./forward";
import { kanaKey, shardOf } from "./normalize";

/** 返す候補の数の上限。dbt_project.yml の autocomplete_top と同じ値 */
export const MAX_LIMIT = 20;
/** 索引のファイルの分け方。scripts/build-data.mjs の TABLES と同じ値にする */
const TOP_SHARDS = 1024;
const LEAF_SHARDS = 8192;

type Kind = "name" | "furigana";
type Row = {
  key: string;
  kind: Kind;
  legal_entity_number: string;
  /** EDINET の提出者の資本金。提出者でない法人は null (列の無い前の索引では undefined) */
  edinet_capital: number | null;
  name: string;
  furigana: string | null;
  local_government_code: string | null;
  street_number: string | null;
};

export type Suggestion = {
  legal_entity_number: string;
  name: string;
  /** 正引きで埋めた候補は null */
  furigana: string | null;
  prefecture: string | null;
  city: string | null;
  /** 正引きで埋めた候補は null */
  street_number: string | null;
  local_government_code: string | null;
  /** 旧商号と照合した候補の、その旧商号 (正引きで埋めた候補だけ) */
  former_name?: string;
  /**
   * 前方一致した候補は、商号かフリガナのどちらと、入力が全体で一致したか (exact)、先頭で一致したか (prefix)。
   * 正引きで埋めた候補は、正引きの evidence.name の値 (DESIGN.md)
   */
  evidence: { name: string } | { furigana: "exact" | "prefix" };
};

let cachedDense: Set<string> | null = null;

/**
 * 法人の多い接頭辞 (約 1 万個)。静的アセットはデプロイと一緒にしか変わらないので、isolate の中で 1 回だけ読む。
 * 読み終えた値だけを覚える (読んでいる途中の Promise を別のリクエストに渡すと、渡したリクエストが先に終わったときに
 * 決着しない)。失敗したときは覚えない (次の問い合わせで読み直す)
 */
const loadDense = async (read: RowReader): Promise<Set<string>> => {
  if (cachedDense) return cachedDense;
  const rows = await read<{ prefix: string }>("data/autocomplete_dense_prefixes.parquet");
  cachedDense = new Set(rows.map((r) => r.prefix));
  return cachedDense;
};

/** 前方一致した文字列の短い順、商号が先、法人番号の順 (autocomplete_top_candidates の rank・autocomplete_leaf_candidates の並びと同じ) */
const byLength = (a: Row, b: Row) =>
  Array.from(a.key).length - Array.from(b.key).length ||
  Number(a.kind === "furigana") - Number(b.kind === "furigana") ||
  a.legal_entity_number.localeCompare(b.legal_entity_number);

/** EDINET の提出者の資本金の大きい順 */
const byCapital = (a: Row, b: Row) =>
  (b.edinet_capital ?? -1) - (a.edinet_capital ?? -1) || byLength(a, b);

/** 入力で始まる行を短い順に並べ、1 社 1 行にする (最も前に並ぶ行を残す) */
const rankLeaf = (rows: readonly Row[], key: string): Row[] => {
  const seen = new Set<string>();
  return rows
    .filter((r) => r.key.startsWith(key))
    .toSorted(byLength)
    .filter((r) => !seen.has(r.legal_entity_number) && seen.add(r.legal_entity_number));
};

/**
 * limit 件を選ぶ。前半 (半分を切り上げた件数) までは EDINET の提出者を資本金の大きい順に、残りは提出者かどうかによらず
 * 短い順に並べる。提出者だけで埋めると、入力と全体で一致する提出者でない法人が候補から落ちるので、半分までにする
 */
const pick = (rows: readonly Row[], limit: number): Row[] => {
  const filers = rows
    .filter((r) => r.edinet_capital != null)
    .toSorted(byCapital)
    .slice(0, Math.ceil(limit / 2));
  const chosen = new Set(filers.map((r) => r.legal_entity_number));
  const rest = rows.filter((r) => !chosen.has(r.legal_entity_number)).toSorted(byLength);
  return [...filers, ...rest].slice(0, limit);
};

/** 入力の文字列 key が始まる、autocomplete_dense_prefixes に無い最も短い接頭辞 (autocomplete_leaf_candidates の leaf) */
const leafOf = (key: string, dense: ReadonlySet<string>): string => {
  const chars = Array.from(key);
  const length = chars.findIndex((_, i) => !dense.has(chars.slice(0, i + 1).join("")));
  return chars.slice(0, length < 0 ? chars.length : length + 1).join("");
};

export const autocomplete = async (
  read: RowReader,
  cities: readonly City[],
  name: string,
  limit: number,
): Promise<Suggestion[]> => {
  const key = kanaKey(name);
  if (key === "") return [];
  const dense = await loadDense(read);
  const rows = dense.has(key)
    ? (
        await read<Row & { prefix: string }>(
          `data/autocomplete_top_candidates/${shardOf(key, TOP_SHARDS)}.parquet`,
        )
      ).filter((r) => r.prefix === key)
    : await (async () => {
        const leaf = leafOf(key, dense);
        const all = await read<Row & { leaf: string }>(
          `data/autocomplete_leaf_candidates/${shardOf(leaf, LEAF_SHARDS)}.parquet`,
        );
        return rankLeaf(
          all.filter((r) => r.leaf === leaf),
          key,
        );
      })();
  const cityOf = new Map(cities.map((c) => [c.local_government_code, c]));
  const prefixed = pick(rows, limit).map((r): Suggestion => {
    const city = r.local_government_code ? cityOf.get(r.local_government_code) : undefined;
    const match = r.key === key ? "exact" : "prefix";
    return {
      legal_entity_number: r.legal_entity_number,
      name: r.name,
      furigana: r.furigana ?? null,
      prefecture: city?.prefecture ?? null,
      city: city?.city_and_county ?? null,
      street_number: r.street_number ?? null,
      local_government_code: r.local_government_code ?? null,
      evidence: r.kind === "name" ? { name: match } : { furigana: match },
    };
  });
  if (prefixed.length >= limit) return prefixed;
  const seen = new Set(prefixed.map((s) => s.legal_entity_number));
  const { candidates } = await forward(read, cities, { name, limit });
  const filled = candidates
    .filter((c) => !seen.has(c.legal_entity_number))
    .map((c): Suggestion => ({
      legal_entity_number: c.legal_entity_number,
      name: c.name,
      furigana: null,
      prefecture: c.prefecture,
      city: c.city,
      street_number: null,
      local_government_code: c.local_government_code,
      ...(c.former_name ? { former_name: c.former_name } : {}),
      evidence: { name: c.evidence.name },
    }));
  return [...prefixed, ...filled].slice(0, limit);
};

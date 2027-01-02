// 企業名と住所から法人番号の候補を返す。規則は DESIGN.md、索引は models/forward/mart/ の dbt のモデルを静的アセットに置いたもの
import { type Client } from "./assets";
import type { Rows } from "./sdb.generated";
import { nameCandidates, type TextCandidates, type TextMatch } from "./name-search";
import { perVersion } from "./per-version";
import { toDate } from "./reverse";
import {
  inputCore,
  organizationForm,
  beforeLegalForm,
  legalForm,
  levenshtein,
  nfkc,
  normalizeAddress,
  normalizeCity,
  townOf,
} from "./normalize";

export type City = Rows["cities"];
type PublicBody = Rows["public_bodies"];

/** 編集距離で比べる候補の数 (全国と、住所の市区町村の中から、それぞれ) */
const COMPARE_TOP = 100;
/** 入力の住所の種類。headquarters は本店、site は支店・事業所 */
export const ADDRESS_KINDS = ["headquarters", "site"] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];
/** address_kind を渡さなければ、address が本店か事業所か分からないものとして照合する */
export type Input = {
  name: string;
  address?: string;
  address_kind?: AddressKind;
  limit?: number;
};

/**
 * 照合の規則 (DESIGN.md の「照合の規則」の表と同じ ID)。bench/ablate.ts が 1 つずつ外して、精度への効き目を測る。
 * 正規化の規則は索引の作り方と一緒に変わるので、ここには含めない
 */
export const RULES = [
  "exact_first",
  "historical_conflict",
  "omitted_form",
  "legal_form",
  "city_match",
  "prefecture_rank",
  "city_search",
  "score",
  "same_name_candidates",
  "prefix_owner",
  "site_owner",
  "former_name",
  "town_match",
  "closed_company",
  "address_kind",
] as const;
export type Rule = (typeof RULES)[number];

export type Row = {
  historical_conflict?: boolean;
  local_government_code: string | null;
  legal_entity_number: string;
  legal_form: string | null;
  /** 商号の本体。旧商号の行 (former がある) は旧商号の本体 */
  core: string;
  /** 今の商号 */
  name: string;
  /** 旧商号の行なら、その旧商号 (今の商号の行と、旧商号の列の無い索引は null か無し) */
  former?: string | null;
  /** 本店所在地の町字の番号 (normalize.ts の townOf)。町字が無い法人と、町字の列の無い索引は null か無し */
  town?: number | null;
  /** 登記記録が閉鎖された日。現存する法人の行は null か無し */
  close_date?: Date | null;
  /** 合併で解散した法人の承継先 */
  successor_legal_entity_number?: string | null;
};

export type Evidence = {
  name: string;
  legal_form: "exact" | "mismatch" | "missing";
  city: "exact" | "mismatch" | "missing";
  town: "exact" | "mismatch" | "missing";
};

export type Candidate = {
  legal_entity_number: string;
  name: string;
  /** 旧商号と照合したときの、その旧商号 (evidence.name の比較の相手) */
  former_name?: string;
  prefecture: string | null;
  city: string | null;
  local_government_code: string | null;
  /** closed は登記記録が閉鎖された法人。商号と所在地は閉鎖された時点のもの */
  status: "active" | "closed";
  /** 閉鎖日 (YYYY-MM-DD) */
  close_date: string | null;
  /** 合併で解散した法人の承継先の法人番号。/v1/reverse で引ける */
  successor_legal_entity_number: string | null;
  evidence: Evidence;
};

export type Status = "matched" | "ambiguous" | "candidates" | "not_found";

/** この文字数までの商号は、近い商号の索引で語をすべて引く */
const SHORT_NAME = 9;

/**
 * 問い合わせの処理の種類。どの索引で答えが決まるかの割合を数えるために記録する。
 * 入力した名前と住所、読み取れた市区町村、返した結果は含めない
 */
export type QueryKind = {
  /** exact: 商号が同じ法人だけで答えた。text: 近い商号の索引も読んだ */
  by: "exact" | "text";
  status: Status;
  /** 法人格を除いた商号が SHORT_NAME 文字以下か */
  short: boolean;
  /** 住所から市区町村を読み取れたか */
  city: boolean;
};

export type Answer = {
  historical_conflict?: true;
  status: Status;
  /** 入力と商号・法人格が同じ法人の数 (住所の市区町村が分かればその中の数)。数えられないときは null */
  same_name_count: number | null;
  results: Candidate[];
};

const COUNTY_TOWN = /^.+郡(.+[町村])$/;

/** 郡名を含む町村の、郡名を除いた町村名 (「北諸県郡三股町」→「三股町」)。郡名が無い市区町村は null */
const townWithoutCounty = (cityAndCounty: string): string | null =>
  COUNTY_TOWN.exec(cityAndCounty)?.[1] ?? null;

/**
 * 住所に含まれる市区町村のうち名前が最も長いもの (「札幌市中央区」を「中央区」より優先)。
 * 住所が都道府県名で始まるときは、その都道府県の市区町村だけを見る。
 * そのままの市区町村名が無ければ、都道府県名の直後にある郡名を除いた町村名も見る
 * 小書きの仮名 (ヶ/ケ) や異体字・旧字体の表記揺れを揃えて照合する
 */
export const citiesIn = (address: string, cities: readonly City[]): City[] => {
  const normAddress = normalizeCity(address);
  const prefecture = cities.find((c) => normAddress.startsWith(c.prefecture))?.prefecture;
  const hits = cities.filter(
    (c) =>
      c.city_and_county !== "" &&
      (prefecture === undefined || c.prefecture === prefecture) &&
      normAddress.includes(normalizeCity(c.city_and_county)),
  );
  if (hits.length > 0) {
    const longest = Math.max(...hits.map((c) => c.city_and_county.length));
    return hits.filter((c) => c.city_and_county.length === longest);
  }
  if (prefecture === undefined) return [];
  const rest = normAddress.slice(prefecture.length);
  const byTown = cities.flatMap((c) => {
    if (c.prefecture !== prefecture) return [];
    const town = townWithoutCounty(c.city_and_county);
    return town !== null && rest.startsWith(normalizeCity(town))
      ? [{ city: c, len: town.length }]
      : [];
  });
  if (byTown.length === 0) return [];
  const longest = Math.max(...byTown.map((x) => x.len));
  return byTown.filter((x) => x.len === longest).map((x) => x.city);
};

/** 市区町村の一覧 (約 1,900 行)。索引のバージョンごとに 1 回だけ読む */
export const loadCities = perVersion(
  (read: Client): Promise<City[]> => read.cities.all(),
  (cities) => cities.length === 0,
);

/** 名前 (市区町村は「都道府県名＋名前」も) から機関を引く表と、その名前の最も長い文字数 */
export type PublicBodies = { byName: Map<string, PublicBody[]>; longest: number };

/** 国の機関と地方公共団体の一覧 (約 8,000 件)。索引のバージョンごとに 1 回だけ読む */
export const loadPublicBodies = perVersion(
  async (read: Client): Promise<PublicBodies> => {
    const rows = await read.public_bodies.all();
    const byName = new Map<string, PublicBody[]>();
    const add = (key: string, b: PublicBody) => byName.set(key, [...(byName.get(key) ?? []), b]);
    for (const b of rows) {
      add(b.core, b);
      // 市区町村などは都道府県名を付けて書かれることがある (東京都千代田区役所)
      if (b.prefixed_core) add(b.prefixed_core, b);
    }
    return {
      byName,
      longest: Math.max(0, ...[...byName.keys()].map((k) => Array.from(k).length)),
    };
  },
  ({ byName }) => byName.size === 0,
);

/** 入力の先頭と一致した機関と、その名前の文字数 */
type Parent = { bodies: PublicBody[]; length: number };

/** 入力の商号の本体の先頭と一致する、最も長い名前の機関 (後ろに 1 文字以上残るもの)。無ければ bodies は [] */
const parentsOf = (core: string, bodies: PublicBodies): Parent => {
  const chars = Array.from(core);
  for (let n = Math.min(chars.length - 1, bodies.longest); n > 0; n--) {
    const hit = bodies.byName.get(chars.slice(0, n).join(""));
    if (hit) return { bodies: hit, length: n };
  }
  return { bodies: [], length: 0 };
};

/** prefix_owner で確かめる先頭の長さ (法人の商号の本体の文字数)。3 文字以下の商号は略称の先頭とも一致する (ソニー損保 → ソニー) */
const MIN_OWNER_PREFIX = 4;
const MAX_OWNER_PREFIX = 50;
/** prefix_owner で、先頭の長さを何通りずつまとめて確かめるか */
const OWNER_BATCH = 8;
/** 同じ商号の法人がこれより多い商号は、ありふれた商号として持ち主にしない */
const MAX_OWNERS = 3;

/** 入力の先頭と一致した持ち主: 機関の名前より長く一致した法人 (無ければ null) と、一致した機関 (無ければ bodies は []) */
type Owner = { company: Row[] | null; parent: Parent };

/**
 * prefix_owner の持ち主: 入力の先頭と一致する最も長い名前の法人か機関 (後ろに 1 文字以上残るもの)。
 * 機関の名前より長い先頭を、長い順に OWNER_BATCH 通りずつ商号が同じ法人の表で確かめ、見つかったところで止める
 */
const ownerOf = async (
  core: string,
  parent: Parent,
  byName: (prefix: string) => Promise<Row[]>,
  tailLength = 1,
): Promise<Owner | null> => {
  const chars = Array.from(core);
  const lengths: number[] = [];
  for (
    let n = Math.min(chars.length - tailLength, MAX_OWNER_PREFIX);
    n > parent.length && n >= MIN_OWNER_PREFIX;
    n--
  )
    lengths.push(n);
  for (let k = 0; k < lengths.length; k += OWNER_BATCH) {
    const found = await Promise.all(
      lengths.slice(k, k + OWNER_BATCH).map(async (n) => {
        const prefix = chars.slice(0, n).join("");
        return byName(prefix);
      }),
    );
    const rows = found.find((r) => r.length > 0);
    // 今の商号と旧商号の両方で一致した法人は 1 つにする
    if (rows) return { company: firstPerCompany(rows.sort(keptFirst), (p) => p), parent };
  }
  return parent.bodies.length > 0 ? { company: null, parent } : null;
};

/** 法人格を含む支店名では、機関に寄せず、法人格が同じ現在の商号だけを候補にする。
 * 長く一致する別会社を飛ばして短い商号に寄せないよう、最長一致を調べてから絞る。 */
const inputOwner = async (read: Client, q: Query): Promise<Owner | null> => {
  const lookup = (key: string) => byName(read, q, key);
  if (!legalForm(q.name)) {
    if (!q.on("prefix_owner")) return null;
    return ownerOf(q.core, parentsOf(q.core, await loadPublicBodies(read)), lookup);
  }
  if (!q.on("site_owner")) return null;
  const suffix = /(?:支店|支社|営業所|事業所|出張所|工場)$/u.exec(q.name.trimEnd());
  if (!suffix) return null;
  const head = beforeLegalForm(q.name);
  if (head === null) return null;
  const parent = { bodies: [], length: 0 };
  // 後株などは法人格の位置で区切れる。前株などは事業所の種別を除き、最長一致を調べる。
  const owners = head
    ? await lookup(head)
    : (await ownerOf(q.core, parent, lookup, suffix[0].length))?.company;
  const company = owners?.filter((p) => !p.former && p.legal_form === q.lf);
  return company?.length ? { company, parent } : null;
};

export type Ranked = { p: Row; ed: number; cityOk: boolean; label?: string };

/** 並べた順のまま、法人ごとに最初の 1 つだけを残す (今の商号と旧商号の両方で一致した法人を 2 回並べない) */
const firstPerCompany = <T>(xs: readonly T[], p: (x: T) => Row): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const cn = p(x).legal_entity_number;
    if (seen.has(cn)) return false;
    seen.add(cn);
    return true;
  });
};

/** 今の商号の行を旧商号の行より先にする比較 */
const currentFirst = (a: Row, b: Row) => Number(Boolean(a.former)) - Number(Boolean(b.former));

/**
 * 同じ法人の行のうち残す 1 つを決める比較: 今の商号の行を先に、旧商号の行どうしは旧商号の順に
 * (索引のファイルの中の行の順は former で並べていないので、それに頼らない)
 */
const keptFirst = (a: Row, b: Row) =>
  currentFirst(a, b) || (a.former ?? "").localeCompare(b.former ?? "");

/** 索引の 1 行が表す商号: 法人と、商号 (旧商号を含む) の本体・法人格 */
const rowKey = (p: Row) => `${p.legal_entity_number}\t${p.core}\t${p.legal_form ?? ""}`;

/** 一致度が同じなら編集距離の小さい商号を優先する。 */
const topByScore = (
  matches: readonly TextMatch[],
  core: string,
  inPrefecture: (row: Row) => boolean,
) => {
  const ranked = matches
    .map(({ row, score }) => ({ row, score, key: rowKey(row), ed: levenshtein(core, row.core) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.ed - b.ed ||
        Number(inPrefecture(b.row)) - Number(inPrefecture(a.row)) ||
        a.key.localeCompare(b.key),
    );
  // 上位 COMPARE_TOP 社の商号を、旧商号の行も含めて残す (1 社が今の商号と旧商号で枠を 2 つ使わないように)
  const companies = new Set<string>();
  return ranked.filter(({ row }) => {
    if (companies.has(row.legal_entity_number)) return true;
    if (companies.size >= COMPARE_TOP) return false;
    companies.add(row.legal_entity_number);
    return true;
  });
};

/** 1 件の問い合わせを、正規化した商号と住所の市区町村にしたもの */
export type Query = {
  input: Input;
  /** 規則を使うか (外した規則は false) */
  on: (rule: Rule) => boolean;
  name: string;
  lf: string | null;
  core: string;
  cityCodes: ReadonlySet<string>;
  /** 住所の市区町村より後ろの先頭の町字の番号。分からなければ null */
  town: number | null;
  legalOk: (p: Row) => boolean;
  cityOk: (p: { local_government_code: string | null }) => boolean;
};

const rowForm = (p: Row) => p.legal_form ?? organizationForm(p.core);

/** 照合の結果を応答の形にする */
const answerOf = (
  q: Query,
  cityOf: ReadonlyMap<string, City>,
  status: Status,
  sameCount: number | null,
  ranked: readonly Ranked[],
): Answer => {
  const { input, name, lf, cityCodes } = q;
  return {
    status,
    same_name_count: sameCount,
    results: ranked.slice(0, input.limit ?? 5).map(({ p, ed, cityOk, label }) => ({
      legal_entity_number: p.legal_entity_number,
      name: p.name,
      ...(p.former ? { former_name: p.former } : {}),
      prefecture:
        (p.local_government_code === null ? undefined : cityOf.get(p.local_government_code))
          ?.prefecture ?? null,
      city:
        (p.local_government_code === null ? undefined : cityOf.get(p.local_government_code))
          ?.city_and_county ?? null,
      local_government_code: p.local_government_code,
      status: p.close_date ? "closed" : "active",
      close_date: toDate(p.close_date ?? null),
      successor_legal_entity_number: p.successor_legal_entity_number ?? null,
      evidence: {
        name:
          label ??
          (ed > 0 ? `edit(${ed})` : p.former ? "former" : name === p.name ? "exact" : "normalized"),
        legal_form: lf === null ? "missing" : lf === rowForm(p) ? "exact" : "mismatch",
        city: !input.address || cityCodes.size === 0 ? "missing" : cityOk ? "exact" : "mismatch",
        town:
          q.town === null || p.town == null || !cityOk
            ? "missing"
            : p.town === q.town
              ? "exact"
              : "mismatch",
      },
    })),
  };
};

/**
 * 住所から市区町村に一致した部分の後ろを取り出す (町字番号の計算用)。
 * normalizeCity は文字数を変えないので、揃えた文字列で見つけた位置で元の住所を切り出す
 */
const restAfterCity = (address: string, city: City): string | null => {
  const normAddress = normalizeCity(address);
  const at = normAddress.indexOf(normalizeCity(city.city_and_county));
  if (at >= 0) return address.slice(at + city.city_and_county.length);
  const town = townWithoutCounty(city.city_and_county);
  return town !== null && normAddress.startsWith(normalizeCity(city.prefecture + town))
    ? address.slice(city.prefecture.length + town.length)
    : null;
};

const queryOf = (input: Input, cities: readonly City[], off: ReadonlySet<Rule>): Query => {
  const on = (rule: Rule) => !off.has(rule);
  const name = nfkc(input.name);
  const core = inputCore(name);
  const lf = legalForm(name) ?? organizationForm(core);
  const address = input.address ? normalizeAddress(input.address) : "";
  const inCities = address ? citiesIn(address, cities) : [];
  const cityCodes = new Set(inCities.map((c) => c.local_government_code));
  const rest = inCities.length > 0 ? restAfterCity(address, inCities[0]) : null;
  return {
    input,
    on,
    name,
    lf,
    core,
    cityCodes,
    town: rest === null ? null : townOf(rest),
    // legal_form: 入力に法人格があれば、法人格が同じ法人だけを一致とみなす
    legalOk: (p) => !on("legal_form") || lf === null || lf === rowForm(p),
    cityOk: (p) => p.local_government_code !== null && cityCodes.has(p.local_government_code),
  };
};

/** town_match: 住所の町字が分かり、市区町村が一致した法人の町字と同じか */
const townOk = (q: Query, p: Row): boolean =>
  q.on("town_match") && q.town !== null && p.town === q.town && q.cityOk(p);

/** town_match: 住所の町字が分かり、市区町村は一致したが町字が違う法人か (法人の町字が分からなければ false) */
const townMismatch = (q: Query, p: Row): boolean =>
  q.on("town_match") && q.town !== null && p.town != null && p.town !== q.town && q.cityOk(p);

/** 本店所在地の都道府県が同じか (市区町村コードの先頭 2 桁が都道府県) */
const samePrefecture = (a: Row, b: Row): boolean =>
  a.local_government_code !== null &&
  a.local_government_code.slice(0, 2) === b.local_government_code?.slice(0, 2);

/** address_kind: 住所の種類が kind と分かっているか */
const addressIs = (q: Query, kind: AddressKind): boolean =>
  q.on("address_kind") && q.input.address_kind === kind;

/**
 * address_kind: 事業所の住所では、本店がほかの市区町村にある同じ商号の法人を指すことがある。商号の本体が同じ法人が
 * 全国でその 1 件だけで、市区町村も一致するときだけ matched のままにし、ほかは candidates にする
 */
const confirmSite = (q: Query, exact: readonly Row[], answer: Answer): Answer => {
  if (!addressIs(q, "site") || answer.status !== "matched") return answer;
  const [top] = answer.results;
  const unique = exact.every((p) => p.legal_entity_number === top.legal_entity_number);
  return unique && top.evidence.city === "exact" && top.evidence.name !== "parent"
    ? answer
    : { ...answer, status: "candidates" };
};

/** 入力と同じ商号・法人格と市区町村を、別の法人が以前に使っていた場合は確定しない。 */
const reviewHistory = (q: Query, exact: readonly Row[], answer: Answer): Answer => {
  if (!q.on("historical_conflict") || answer.status !== "matched") return answer;
  const [top] = answer.results;
  if (
    top.evidence.city !== "exact" ||
    !exact.some(
      (p) =>
        p.historical_conflict &&
        p.legal_entity_number === top.legal_entity_number &&
        (p.former ?? null) === (top.former_name ?? null) &&
        q.legalOk(p) &&
        q.cityOk(p),
    )
  )
    return answer;
  return { ...answer, status: "candidates", historical_conflict: true };
};

/** city_match: 住所の市区町村が分かるときは、市区町村まで一致して初めて一致とみなす */
const cityMatches = (q: Query, p: Row): boolean =>
  !q.on("city_match") || q.cityCodes.size === 0 || q.cityOk(p);

/**
 * 商号が同じ法人のうち、法人格 (住所の市区町村が分かれば市区町村も) が一致するもの。旧商号で一致した法人も含み、
 * 今の商号と旧商号の両方で一致した法人は 1 つに数える
 */
const sameOf = (q: Query, exact: readonly Row[]): Row[] =>
  firstPerCompany(exact.filter((p) => q.legalOk(p) && cityMatches(q, p)).sort(keptFirst), (p) => p);

/**
 * 商号が同じ法人で答えが決まれば、その応答。商号と法人格 (住所の市区町村が分かれば市区町村も) が一致する
 * 法人が 1 件だけなら matched。決まらなければ null
 */
const answerByExact = (
  q: Query,
  cityOf: ReadonlyMap<string, City>,
  exact: readonly Row[],
): Answer | null => {
  // exact_first: 商号が同じ法人で 1 件に決まれば、bigram の索引を引かずに答える
  const same = new Set(sameOf(q, exact));
  if (!q.on("exact_first") || same.size !== 1) return null;
  // town_match: 町字が違えば、別の法人の可能性を確かめるため、bigram の索引も引く
  if ([...same].some((p) => townMismatch(q, p))) return null;
  // 一致とみなした法人を先頭に、商号が同じで法人格や市区町村が違う法人も後ろの候補に並べる
  const ranked = exact
    .map((p) => ({ p, ed: 0, cityOk: q.cityOk(p) }))
    .sort(
      (a, b) =>
        Number(same.has(b.p)) - Number(same.has(a.p)) ||
        Number(b.cityOk) - Number(a.cityOk) ||
        Number(q.legalOk(b.p)) - Number(q.legalOk(a.p)) ||
        currentFirst(a.p, b.p) ||
        a.p.legal_entity_number.localeCompare(b.p.legal_entity_number) ||
        keptFirst(a.p, b.p),
    );
  return answerOf(
    q,
    cityOf,
    "matched",
    1,
    firstPerCompany(ranked, (r) => r.p),
  );
};

/**
 * 住所がその機関の場所にあるか。住所の市区町村が分からなければ true。国の機関は場所を問わない。
 * 市区町村は、住所の市区町村の名前がその名前で始まるとき (札幌市北区は札幌市)。
 * 都道府県と、一部事務組合などは、住所の都道府県が同じとき
 */
const placeOk = (q: Query, cityOf: ReadonlyMap<string, City>, b: PublicBody): boolean => {
  if (b.kind === "101" || q.cityCodes.size === 0) return true;
  const cities = [...q.cityCodes].flatMap((c) => cityOf.get(c) ?? []);
  const isCity = [...cityOf.values()].some(
    (c) => c.prefecture === b.prefecture && c.city_and_county.startsWith(b.name),
  );
  return cities.some(
    (c) => c.prefecture === b.prefecture && (!isCity || c.city_and_county.startsWith(b.name)),
  );
};

/**
 * prefix_owner: 入力の先頭と一致した持ち主 (ownerOf) を候補の先頭に並べた応答。入力の全体と商号が同じ法人か、
 * 入力の全体に近い商号の法人があれば null (その法人を優先する)。
 * 入力が、法人の種類を前に付けた別の法人の商号の末尾 (横浜市立大学 → 公立大学法人横浜市立大学) か、誤字のときに
 * あたる。後ろに続く商号 (横浜市水道局職員厚生会) は部局の中の別の組織なので見ない。持ち主そのもの
 * (茨城県庁 → 茨城県) は 1 文字違いでも見ない。持ち主の名前で始まる別の法人の誤字と読める入力も null
 */
const ownerAnswer = (
  q: Query,
  cityOf: ReadonlyMap<string, City>,
  owner: Owner,
  exact: readonly Row[],
  ranked: readonly Ranked[],
): Answer | null => {
  if (exact.length > 0) return null;
  /** 持ち主を除いた候補。入力の全体に近い商号の法人があれば null */
  const othersOf = (owners: readonly { legal_entity_number: string }[]): Ranked[] | null => {
    const ids = new Set(owners.map((p) => p.legal_entity_number));
    const others = ranked.filter((r) => !ids.has(r.p.legal_entity_number));
    return others.some((r) => r.ed <= 1 || r.p.core.endsWith(q.core)) ? null : others;
  };
  // 法人: 先頭の一致は略称 (北海道電力NW) や今は無い子会社の名前でも起きるので、matched にせず候補の先頭に並べる。
  // 近い商号を読めていない (ranked が空) ときは、入力の全体に近い法人が無いことを確かめられないので並べない。
  // 同じ商号の法人が多いありふれた商号も並べない。このときも機関には戻らない (入力は機関の部局ではなく、
  // 機関の名前で始まる法人の支店などなので、機関に matched にすると誤る)
  const owners = owner.company;
  if (owners !== null) {
    if (ranked.length === 0 || owners.length > MAX_OWNERS) return null;
    const others = othersOf(owners);
    if (others === null) return null;
    // 持ち主の商号で始まる別の法人が、持ち主の後ろの文字数より少ない編集で入力に届くなら、入力はその法人の
    // 誤字と読める (茨城県交通サビース → 茨城県交通サービス)。持ち主を先頭に並べない
    // 商号の先頭が入力と同じ法人 (score の prefix) があれば、入力はその法人の末尾が欠けた名前と読める
    // (茨城県交通サー → 茨城県交通サービス)。機関の部局では見ない (後ろに続く商号は部局の中の別の組織)
    const rest = Array.from(q.core).length - Array.from(owners[0].core).length;
    if (
      others.some(
        (r) => (r.p.core.startsWith(owners[0].core) && r.ed < rest) || r.label === "prefix",
      )
    )
      return null;
    const firsts: Ranked[] = owners
      .map((p) => ({ p, ed: 0, cityOk: q.cityOk(p), label: "parent" }))
      .sort(
        (a, b) =>
          Number(b.cityOk) - Number(a.cityOk) ||
          a.p.legal_entity_number.localeCompare(b.p.legal_entity_number),
      );
    return answerOf(q, cityOf, "candidates", sameOf(q, exact).length, [...firsts, ...others]);
  }
  // 機関: 住所が分かるときは、住所がその機関の場所にあるものに絞る。住所が別の場所を指せば matched にしない
  const bodies = owner.parent.bodies;
  if (bodies.length === 0) return null;
  const others = othersOf(bodies);
  if (others === null) return null;
  // 機関の名前で始まる別の法人が、機関の後ろの文字数の半分より少ない編集で入力に届くなら、入力はその法人の誤字と読める
  // (津別町農業協組同合 → 津別町農業協同組合)。法人の持ち主より厳しくするのは、部局の名前どうしは
  // 「局」「事務所」などの文字が重なりやすく、別の組織にも後ろの文字数より少ない編集で届くため。
  // 入力の全体で始まる法人 (茨城県土浦土木事務所職員会) は部局の中の別の組織なので見ない
  const chars = Array.from(q.core);
  const head = chars.slice(0, owner.parent.length).join("");
  const rest = chars.length - owner.parent.length;
  const near = (r: Ranked) =>
    r.p.core.startsWith(head) && !r.p.core.startsWith(q.core) && r.ed * 2 < rest;
  if (others.some(near)) return null;
  const inPlace = bodies.filter((b) => placeOk(q, cityOf, b));
  const picked = inPlace.length > 0 ? inPlace : bodies;
  const parents: Ranked[] = bodies
    .map((b) => ({
      p: { ...b, legal_form: null },
      ed: 0,
      cityOk: q.cityCodes.size > 0 && placeOk(q, cityOf, b),
      label: "parent",
    }))
    .sort((a, b) => Number(b.cityOk) - Number(a.cityOk));
  const status: Status =
    inPlace.length === 0 ? "candidates" : picked.length === 1 ? "matched" : "ambiguous";
  return answerOf(q, cityOf, status, picked.length, [...parents, ...others]);
};

/**
 * score: 候補を並べる 1 つの値 (小さいほど前)。照合判定 (先頭の候補) と候補の順位の両方に使う。単位は商号の編集距離
 */
const SCORE_WEIGHTS = {
  prefix: 0.75,
  city: 1,
  legalForm: 0.5,
  former: 0.25,
  town: 1,
};

/** 住所の町字が分かり、市区町村と町字が同じ法人か (規則の有無によらない) */
const townHit = (q: Query, p: Row): boolean => q.town !== null && p.town === q.town && q.cityOk(p);

const scoreOf = (
  q: Query,
  r: { p: Row; ed: number; cityOk: boolean; legal: boolean; label?: string },
) => {
  if (!q.on("score")) return r.ed;
  const w = SCORE_WEIGHTS;
  const name = r.label === "prefix" ? w.prefix : r.ed;
  const city = q.cityCodes.size > 0 && !r.cityOk ? w.city : 0;
  const legalForm = r.legal ? 0 : w.legalForm;
  const former = r.ed === 0 && r.p.former ? w.former : 0;
  const town = townHit(q, r.p) ? w.town : 0;
  return name + city + legalForm - former - town;
};

/** 商号の本体が key と同じ法人。旧商号の規則 (former_name) を外したときは、旧商号の行を除く */
const byName = async (read: Client, q: Query, key: string): Promise<Row[]> => {
  const rows = key ? await read.exact_names.byName(key) : [];
  return q.on("former_name") ? rows : rows.filter((row) => !row.former);
};

/** 閉鎖法人の市区町村は、同名の承継先の番号を確認できるまで絞り込まない。 */
const closedOf = async (read: Client, q: Query): Promise<Row[]> => {
  if (!q.on("closed_company") || !q.core) return [];
  const rows: Row[] = await read.closed_names.byName(q.core);
  return rows.filter((p) => q.legalOk(p));
};

/** 同名の閉鎖法人と取り違える場合は、存続法人への自動確定を保留する。
 * 承継関係は番号でのみ判定する。関係が不明でも市区町村と町字が一致すれば要確認。 */
const reviewClosed = (
  q: Query,
  cityOf: ReadonlyMap<string, City>,
  answer: Answer,
  closed: readonly Row[],
): Answer => {
  if (answer.status !== "matched" || !closed.length) return answer;
  const [top, ...others] = answer.results;
  const predecessor = (p: Row) => p.successor_legal_entity_number === top.legal_entity_number;
  const rivals = closed
    .filter((p) => predecessor(p) || townOk(q, p))
    .sort(
      (a, b) =>
        Number(predecessor(b)) - Number(predecessor(a)) ||
        a.legal_entity_number.localeCompare(b.legal_entity_number),
    );
  if (!rivals.length) {
    // 同じ市区町村・同じ商号でも町字が異なる場合、他市の候補より前に1件だけ残す。
    // 先頭と確定判定は維持する。別法人の承継先とは推測しない。
    const limit = q.input.limit ?? 5;
    if (limit === 1 || top.evidence.city !== "exact" || top.evidence.name !== "exact")
      return answer;
    const extra = closed
      .filter((p) => q.cityOk(p) && p.name === q.name && townMismatch(q, p))
      .sort((a, b) => a.legal_entity_number.localeCompare(b.legal_entity_number))[0];
    if (!extra || answer.results.some((p) => p.legal_entity_number === extra.legal_entity_number))
      return answer;
    const at = answer.results.findIndex((p) => p.evidence.city !== "exact");
    if (at < 0 && answer.results.length >= limit) return answer;
    const results = [...answer.results];
    const [candidate] = answerOf(q, cityOf, "candidates", answer.same_name_count, [
      { p: extra, ed: 0, cityOk: true },
    ]).results;
    results.splice(at < 0 ? results.length : at, 0, candidate);
    return { ...answer, results: results.slice(0, limit) };
  }
  const { results } = answerOf(
    q,
    cityOf,
    "candidates",
    answer.same_name_count,
    rivals.map((p) => ({ p, ed: 0, cityOk: q.cityOk(p) })),
  );
  const ids = new Set(results.map((p) => p.legal_entity_number));
  return {
    ...answer,
    status: "candidates",
    results: [top, ...results, ...others.filter((p) => !ids.has(p.legal_entity_number))].slice(
      0,
      q.input.limit ?? 5,
    ),
  };
};

/** 商号の本体が近い法人 */
const byText = (read: Client, q: Query): Promise<TextCandidates> =>
  nameCandidates(read.exact_names.byText, q.core, {
    cities: q.on("city_search") ? [...q.cityCodes] : [],
    former: q.on("former_name"),
  });

/** bigram の索引で見つけた近い商号を候補に並べた応答 */
const answerByFuzzy = (
  q: Query,
  cityOf: ReadonlyMap<string, City>,
  exact: readonly Row[],
  closed: readonly Row[],
  candidates: TextCandidates,
  owner: Owner | null,
): Answer => {
  // 同じ商号を全国の候補に加え、転置索引で一致済みでも全語分を再加点する。
  const scores = new Map(candidates.unfiltered.map((hit) => [rowKey(hit.row), hit.score]));
  const rows = new Map(
    [...candidates.unfiltered, ...candidates.filtered].map((hit) => [rowKey(hit.row), hit.row]),
  );
  if (q.on("same_name_candidates") && candidates.queryScore !== null) {
    for (const row of exact) {
      const key = rowKey(row);
      scores.set(key, (scores.get(key) ?? 0) + candidates.queryScore);
      rows.set(key, row);
    }
  }
  // 都道府県名だけの入力では、同点の同名候補の順序だけを変える。
  // 事業所の県から本店を推測しない。全国の同名件数と市区町村の根拠を維持する。
  const pref =
    q.on("prefecture_rank") && !addressIs(q, "site") && !q.cityCodes.size && q.input.address
      ? normalizeAddress(q.input.address)
      : null;
  const inPrefecture = (p: Row) =>
    !!pref &&
    p.core === q.core &&
    q.legalOk(p) &&
    p.local_government_code !== null &&
    cityOf.get(p.local_government_code)?.prefecture === pref;
  const general = topByScore(
    [...scores].map(([key, score]) => ({ row: rows.get(key)!, score })),
    q.core,
    inPrefecture,
  );
  const local = topByScore(
    q.on("city_search") && q.cityCodes.size
      ? candidates.filtered.map((hit) => ({ row: rows.get(rowKey(hit.row))!, score: hit.score }))
      : [],
    q.core,
    inPrefecture,
  );
  // score: 入力が商号の先頭と一致して後ろに文字が続く候補 (末尾が欠けた入力)
  const prefixed = (p: Row) =>
    q.on("score") && p.core.length > q.core.length && p.core.startsWith(q.core);
  const best = new Map(general.map((hit) => [hit.key, hit]));
  for (const hit of local) {
    if (!best.has(hit.key) || hit.score > best.get(hit.key)!.score) best.set(hit.key, hit);
  }
  // closed_company: 商号が同じ閉鎖した法人も、同じ点数で並べる
  const closedHits = closed.map((row) => ({ row, score: 0, ed: 0 }));
  const sorted = [...best.values(), ...closedHits]
    .map(({ row: p, score, ed }) => {
      const r = {
        p,
        score,
        ed,
        cityOk: q.cityOk(p),
        legal: q.legalOk(p),
        ...(prefixed(p) ? { label: "prefix" } : {}),
      };
      return { ...r, cost: scoreOf(q, r) };
    })
    .sort(
      (a, b) =>
        a.cost - b.cost ||
        Number(Boolean(a.p.close_date)) - Number(Boolean(b.p.close_date)) ||
        a.ed - b.ed ||
        Number(b.legal) - Number(a.legal) ||
        currentFirst(a.p, b.p) ||
        b.score - a.score ||
        Number(inPrefecture(b.p)) - Number(inPrefecture(a.p)) ||
        a.p.legal_entity_number.localeCompare(b.p.legal_entity_number),
    );
  // 今の商号と旧商号の両方で候補になった法人は、前に並んだ方だけを残す
  const ranked = firstPerCompany(sorted, (r) => r.p);
  const top = ranked[0];
  const sameCount =
    candidates.queryScore !== null || exact.length > 0 ? sameOf(q, exact).length : null;
  const byOwner =
    owner === null || closed.length > 0 ? null : ownerAnswer(q, cityOf, owner, exact, ranked);
  if (byOwner) return byOwner;
  // town_match: 町字が違い、近い商号 (1 文字違いまで) に町字の合う法人があるか、同じ都道府県のほかの市区町村に
  // 商号が同じ法人があれば (入力はその法人の支店の住所と読める)、商号が同じでも 1 件に決めない。
  // 本店の住所と分かっていれば (address_kind)、支店の住所とは読まない
  const townRival =
    top !== undefined &&
    townMismatch(q, top.p) &&
    (ranked.some((r) => r !== top && r.ed <= 1 && townOk(q, r.p)) ||
      (!addressIs(q, "headquarters") &&
        exact.some((p) => q.legalOk(p) && !q.cityOk(p) && samePrefecture(p, top.p))));
  const isExact =
    top !== undefined &&
    top.ed === 0 &&
    top.legal &&
    cityMatches(q, top.p) &&
    !townRival &&
    !top.p.close_date;
  // 商号が同じ条件の法人が 1 件なら matched (ふつうは answerByExact で答えている)、複数なら ambiguous
  const status: Status = isExact
    ? sameCount === 1
      ? "matched"
      : "ambiguous"
    : ranked.length > 0
      ? "candidates"
      : "not_found";
  // 町字が違うのに法人格を省いた名前だけで確定しない。
  // 索引では法人格を残す種類があり、文字数の差だけで同じ市区町村の候補が下位になる。
  if (
    q.on("omitted_form") &&
    status === "matched" &&
    q.lf === null &&
    top.p.legal_form &&
    townMismatch(q, top.p)
  ) {
    const rival = ranked.find(
      (r) =>
        r !== top &&
        townOk(q, r.p) &&
        !r.p.close_date &&
        !r.p.former &&
        r.p.legal_form === null &&
        r.p.core !== q.core &&
        r.p.core.slice(organizationForm(r.p.core)?.length ?? 0) === q.core,
    );
    if (rival)
      return answerOf(q, cityOf, "candidates", sameCount, [
        top,
        rival,
        ...ranked.slice(1).filter((r) => r !== rival),
      ]);
  }
  return answerOf(q, cityOf, status, sameCount, ranked);
};

/**
 * 正引き。まず商号が同じ法人を引き、それで答えが決まらない問い合わせだけ bigram の索引で近い商号を検索する。
 * 引く bigram を決める表は、商号が同じ法人の表と並べて読む (答えが決まるのを待ってから読むと、往復が 1 回増える)。
 * 複数の問い合わせは並べて読む (同じファイルは 1 回だけ読む)。応答は inputs と同じ順
 */
export const forwardMany = async (
  read: Client,
  cities: readonly City[],
  inputs: readonly Input[],
  off: ReadonlySet<Rule> = new Set(),
  note?: (kind: QueryKind) => void,
): Promise<Answer[]> => {
  const queries = inputs.map((input) => queryOf(input, cities, off));
  const cityOf = new Map(cities.map((c) => [c.local_government_code, c]));
  const exact = Promise.all(queries.map((q) => byName(read, q, q.core)));
  // 答えが決まる問い合わせでは使わないので待たない。失敗は、使う問い合わせの byText で返す
  for (const q of queries) read.exact_names.byText.terms(q.core).catch(() => {});
  const [rows, closures] = await Promise.all([
    exact,
    Promise.all(queries.map((q) => closedOf(read, q))),
  ]);
  const answers: Answer[] = [];
  // 1 件で多くの行を読むので、商号で決まらない問い合わせは順に処理する
  for (const [i, q] of queries.entries()) {
    const byExact = answerByExact(q, cityOf, rows[i]);
    const closed = closures[i].filter((p) => cityMatches(q, p));
    const review = (answer: Answer) => {
      const active = reviewClosed(q, cityOf, answer, closures[i]);
      return reviewHistory(q, rows[i], confirmSite(q, rows[i], active));
    };
    const found = byExact && review(byExact);
    const kind = (by: QueryKind["by"], status: Status): QueryKind => ({
      by,
      status,
      short: Array.from(q.core).length <= SHORT_NAME,
      city: q.cityCodes.size > 0,
    });
    if (found) {
      note?.(kind("exact", found.status));
      answers.push(found);
      continue;
    }
    const [candidates, owner] = await Promise.all([
      byText(read, q),
      rows[i].length === 0 && closed.length === 0 ? inputOwner(read, q) : null,
    ]);
    const answer = review(answerByFuzzy(q, cityOf, rows[i], closed, candidates, owner));
    note?.(kind("text", answer.status));
    answers.push(answer);
  }
  return answers;
};

/** 1 件の正引き */
export const forward = async (
  read: Client,
  cities: readonly City[],
  input: Input,
  off: ReadonlySet<Rule> = new Set(),
  note?: (kind: QueryKind) => void,
): Promise<Answer> => (await forwardMany(read, cities, [input], off, note))[0];

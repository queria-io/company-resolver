// 企業名と住所から法人番号の候補を返す。規則は DESIGN.md、索引は models/forward/mart/ の dbt のモデルを静的アセットに置いたもの
import { type RowReader } from "./assets";
import {
  bigrams,
  cityBucket,
  coreName,
  legalForm,
  levenshtein,
  nfkc,
  shardOf,
  townOf,
} from "./normalize";

/** 1 件の検索で引く bigram の数。出現する法人が少ない順に取る */
const RAREST_GRAMS = 8;
/** 全国で読む行の上限。出現する法人が少ない bigram から順に、合計がこれに収まるものだけを全国で読む */
const NATIONAL_ROWS = 10_000;
/** まとめて照合するとき、同時に進める近い商号の検索の数 (読んだ行を持つメモリを抑える) */
const FUZZY_CONCURRENCY = 1;
/** 編集距離で比べる候補の数 (全国と、住所の市区町村の中から、それぞれ) */
const COMPARE_TOP = 100;
/** 索引のファイルの分け方。shard の数は scripts/build-data.mjs の TABLES、区分の数は dbt_project.yml の vars と同じ値にする */
const NAME_SHARDS = 8192;
const GRAM_SHARDS = 1024;
const RARE_SHARDS = 8192;
const CITY_BUCKETS = 64;

export type Input = { name: string; address?: string; limit?: number };

/**
 * 照合の規則 (DESIGN.md の「照合の規則」の表と同じ ID)。bench/ablate.ts が 1 つずつ外して、精度への効き目を測る。
 * 正規化の規則は索引の作り方と一緒に変わるので、ここには含めない
 */
export const RULES = [
  "exact_first",
  "legal_form",
  "city_match",
  "city_search",
  "city_rank",
  "same_name_candidates",
  "prefix_owner",
  "prefix_rank",
  "former_name",
  "candidate_weights",
  "town_match",
] as const;
export type Rule = (typeof RULES)[number];

export type City = { local_government_code: string; prefecture: string; city_and_county: string };
export type Row = {
  local_government_code: string;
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
};

export type Evidence = {
  name: string;
  legal_form: "exact" | "mismatch" | "missing";
  city: "exact" | "mismatch" | "missing";
  town: "exact" | "mismatch" | "missing";
};

export type Candidate = {
  corporate_number: string;
  name: string;
  /** 旧商号と照合したときの、その旧商号 (evidence.name の比較の相手) */
  former_name?: string;
  prefecture: string | null;
  city: string | null;
  lg_code: string;
  evidence: Evidence;
};

export type Status = "matched" | "ambiguous" | "candidates" | "not_found";

export type Answer = {
  status: Status;
  /** 入力と商号・法人格が同じ法人の数 (住所の市区町村が分かればその中の数)。数えられないときは null */
  same_name_count: number | null;
  candidates: Candidate[];
};

const PREFECTURE_PREFIX = /^(東京都|北海道|京都府|大阪府|.{2,3}県)/;

/**
 * 住所に含まれる市区町村のうち名前が最も長いもの (「札幌市中央区」を「中央区」より優先)。
 * 住所が都道府県名で始まるときは、その都道府県の市区町村だけを見る
 */
export const citiesIn = (address: string, cities: readonly City[]): City[] => {
  const hasPrefecture = PREFECTURE_PREFIX.test(address);
  const hits = cities.filter(
    (c) =>
      c.city_and_county !== "" &&
      address.includes(c.city_and_county) &&
      (!hasPrefecture || address.startsWith(c.prefecture)),
  );
  const longest = Math.max(0, ...hits.map((c) => c.city_and_county.length));
  return hits.filter((c) => c.city_and_county.length === longest);
};

let cachedCities: City[] | null = null;

/**
 * 市区町村の一覧 (約 1,900 行)。静的アセットはデプロイと一緒にしか変わらないので、isolate の中で 1 回だけ読む。
 * 読み終えた値だけを覚える (読んでいる途中の Promise を別のリクエストに渡すと、渡したリクエストが先に終わったときに
 * 決着しない)。失敗したときと空だったときは覚えない (次の問い合わせで読み直す)
 */
export const loadCities = async (read: RowReader): Promise<City[]> => {
  if (cachedCities) return cachedCities;
  const cities = await read<City>("data/cities.parquet");
  if (cities.length > 0) cachedCities = cities;
  return cities;
};

/** 国の機関と地方公共団体 (forward.public_bodies) */
type PublicBody = {
  legal_entity_number: string;
  name: string;
  core: string;
  kind: string;
  prefecture: string | null;
  local_government_code: string;
  /** 都道府県名を付けた名前の本体 (東京都千代田区)。dbt の public_bodies が作る */
  prefixed_core: string | null;
};
/** 名前 (市区町村は「都道府県名＋名前」も) から機関を引く表と、その名前の最も長い文字数 */
export type PublicBodies = { byName: Map<string, PublicBody[]>; longest: number };

let cachedBodies: PublicBodies | null = null;

/**
 * 国の機関と地方公共団体の一覧 (約 8,000 件)。isolate の中で 1 回だけ読む。読み終えた値だけを覚える
 * (読んでいる途中の Promise を別のリクエストに渡すと、渡したリクエストが先に終わったときに決着しない)。
 * 失敗したときと空だったときは覚えない (次の問い合わせで読み直す)
 */
export const loadPublicBodies = async (read: RowReader): Promise<PublicBodies> => {
  if (cachedBodies) return cachedBodies;
  const rows = await read<PublicBody>("data/public_bodies.parquet");
  const byName = new Map<string, PublicBody[]>();
  const add = (key: string, b: PublicBody) => byName.set(key, [...(byName.get(key) ?? []), b]);
  for (const b of rows) {
    add(b.core, b);
    // 市区町村などは都道府県名を付けて書かれることがある (東京都千代田区役所)
    if (b.prefixed_core) add(b.prefixed_core, b);
  }
  const bodies = {
    byName,
    longest: Math.max(0, ...[...byName.keys()].map((k) => Array.from(k).length)),
  };
  if (byName.size > 0) cachedBodies = bodies;
  return bodies;
};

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
  bodies: PublicBodies,
  read: RowReader,
  keep: (p: Row) => boolean,
): Promise<Owner | null> => {
  const parent = parentsOf(core, bodies);
  const chars = Array.from(core);
  const lengths: number[] = [];
  for (
    let n = Math.min(chars.length - 1, MAX_OWNER_PREFIX);
    n > parent.length && n >= MIN_OWNER_PREFIX;
    n--
  )
    lengths.push(n);
  for (let k = 0; k < lengths.length; k += OWNER_BATCH) {
    const found = await Promise.all(
      lengths.slice(k, k + OWNER_BATCH).map(async (n) => {
        const prefix = chars.slice(0, n).join("");
        // 入力ごとに違うファイルなので、覚えずに読み捨てる
        return (await read<Row>(exactPath(prefix), false)).filter(
          (r) => r.core === prefix && keep(r),
        );
      }),
    );
    const rows = found.find((r) => r.length > 0);
    // 今の商号と旧商号の両方で一致した法人は 1 つにする
    if (rows) return { company: firstPerCompany(rows.sort(keptFirst), (p) => p), parent };
  }
  return parent.bodies.length > 0 ? { company: null, parent } : null;
};

type Gram = { g: string; df: number | bigint; idf: number; common_id: number | null };
type Posting = Row & { g: string };
/** 引く bigram と、全国で読むか */
type Chosen = { g: string; df: number; idf: number; commonId: number | null; national: boolean };

const exactPath = (core: string) => `data/exact_names/${shardOf(core, NAME_SHARDS)}.parquet`;
const gramPath = (g: string) => `data/grams/${shardOf(g, GRAM_SHARDS)}.parquet`;
const rarePath = (g: string) => `data/rare_postings/${shardOf(g, RARE_SHARDS)}.parquet`;
const commonPath = (id: number, bucket: number) => `data/common_postings/${id}/${bucket}.parquet`;

export type Ranked = { p: Row; ed: number; cityOk: boolean; label?: string };

/** 索引の 1 行が表す商号: 法人と、商号 (旧商号を含む) の本体・法人格 */
const rowKey = (p: Row) => `${p.legal_entity_number}\t${p.core}\t${p.legal_form ?? ""}`;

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

/**
 * IDF の合計の上位 COMPARE_TOP 社の商号 (rowKey) と合計。旧商号の行は今の商号と別に合計し、同じ法人の行はすべて残す。合計が同じなら商号の編集距離の小さい順
 * (全国で読む bigram が少なく同じ合計の法人が多いとき、入力に近い商号を落とさないため)
 */
const topByScore = (
  rows: readonly Posting[],
  idf: ReadonlyMap<string, number>,
  core: string,
): Map<string, number> => {
  const scores = new Map<string, number>();
  const distance = new Map<string, number>();
  for (const r of rows) {
    const key = rowKey(r);
    scores.set(key, (scores.get(key) ?? 0) + (idf.get(r.g) ?? 0));
    // 商号ごとに 1 回だけ計算する (rows には同じ商号が bigram の数だけある)
    if (!distance.has(key)) distance.set(key, levenshtein(core, r.core));
  }
  // 上位 COMPARE_TOP 社の商号を、旧商号の行も含めて残す (1 社が今の商号と旧商号で枠を 2 つ使わないように)
  const companies = new Set<string>();
  return new Map(
    [...scores]
      .sort(
        ([a, x], [b, y]) =>
          y - x || (distance.get(a) ?? 0) - (distance.get(b) ?? 0) || a.localeCompare(b),
      )
      .filter(([key]) => {
        const cn = key.slice(0, key.indexOf("\t"));
        if (companies.has(cn)) return true;
        if (companies.size >= COMPARE_TOP) return false;
        companies.add(cn);
        return true;
      }),
  );
};

/** 1 件の問い合わせを、正規化した商号と住所の市区町村にしたもの */
type Query = {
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
  cityOk: (p: { local_government_code: string }) => boolean;
};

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
    candidates: ranked.slice(0, input.limit ?? 5).map(({ p, ed, cityOk, label }) => ({
      corporate_number: p.legal_entity_number,
      name: p.name,
      ...(p.former ? { former_name: p.former } : {}),
      prefecture: cityOf.get(p.local_government_code)?.prefecture ?? null,
      city: cityOf.get(p.local_government_code)?.city_and_county ?? null,
      lg_code: p.local_government_code,
      evidence: {
        name:
          label ??
          (ed > 0 ? `edit(${ed})` : p.former ? "former" : name === p.name ? "exact" : "normalized"),
        legal_form: lf === null ? "missing" : lf === p.legal_form ? "exact" : "mismatch",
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

const queryOf = (input: Input, cities: readonly City[], off: ReadonlySet<Rule>): Query => {
  const on = (rule: Rule) => !off.has(rule);
  const name = nfkc(input.name);
  const lf = legalForm(name);
  const address = input.address ? nfkc(input.address) : "";
  const inCities = address ? citiesIn(address, cities) : [];
  const cityCodes = new Set(inCities.map((c) => c.local_government_code));
  const cityAt = inCities.length > 0 ? address.indexOf(inCities[0].city_and_county) : -1;
  return {
    input,
    on,
    name,
    lf,
    core: coreName(name),
    cityCodes,
    town: cityAt < 0 ? null : townOf(address.slice(cityAt + inCities[0].city_and_county.length)),
    // legal_form: 入力に法人格があれば、法人格が同じ法人だけを一致とみなす
    legalOk: (p) => !on("legal_form") || lf === null || lf === p.legal_form,
    cityOk: (p) => cityCodes.has(p.local_government_code),
  };
};

/** former_name: 旧商号の行も照合に使う。外したときは今の商号の行だけを使う */
const usable = (q: Query, p: Row): boolean => q.on("former_name") || !p.former;

/** town_match: 住所の町字が分かり、市区町村が一致した法人の町字と同じか */
const townOk = (q: Query, p: Row): boolean =>
  q.on("town_match") && q.town !== null && p.town === q.town && q.cityOk(p);

/** town_match: 住所の町字が分かり、市区町村は一致したが町字が違う法人か (法人の町字が分からなければ false) */
const townMismatch = (q: Query, p: Row): boolean =>
  q.on("town_match") && q.town !== null && p.town != null && p.town !== q.town && q.cityOk(p);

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
  // town_match: 町字が違えば、近い商号に町字の合う法人が無いかを確かめるため、bigram の索引も引く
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
 * 引く bigram: 出現する法人が少ない順に RAREST_GRAMS 個。合計が NATIONAL_ROWS に収まるものは全国で読む。
 * 共通の bigram (出現が NATIONAL_ROWS を超える) は全国では読まない (1 件で数十万行になり、Worker のメモリに収まらない)
 */
const chooseGrams = async (q: Query, read: RowReader): Promise<Chosen[]> => {
  const wanted = new Set(bigrams(q.core));
  const shards = [...new Set([...wanted].map(gramPath))];
  const rows = (await Promise.all(shards.map((p) => read<Gram>(p)))).flat();
  let total = 0;
  return rows
    .filter((r) => wanted.has(r.g))
    .map((r) => ({ g: r.g, df: Number(r.df), idf: r.idf, commonId: r.common_id }))
    .sort((a, b) => a.df - b.df || (a.g < b.g ? -1 : 1))
    .slice(0, RAREST_GRAMS)
    .map((r) => {
      total += r.df;
      return { ...r, national: r.commonId === null && total <= NATIONAL_ROWS };
    });
};

/**
 * 引く bigram の行。全国で読む bigram は全部の行、残りは住所の市区町村の行だけ。共通でない bigram は bigram の
 * shard のファイル、共通の bigram (common_id がある) は市区町村の区分ごとのファイルにある (全国では読まない)
 */
const postingsOf = async (
  q: Query,
  chosen: readonly Chosen[],
  read: RowReader,
): Promise<Posting[]> => {
  const buckets = [...new Set([...q.cityCodes].map((c) => cityBucket(c, CITY_BUCKETS)))];
  // city_search: 全国で読まない bigram も、住所の市区町村の中では読む
  const local = q.on("city_search") && q.cityCodes.size > 0;
  const reads = chosen.flatMap((c) => {
    if (!c.national && !local) return [];
    const { commonId } = c;
    const paths = commonId === null ? [rarePath(c.g)] : buckets.map((b) => commonPath(commonId, b));
    return paths.map(async (p) =>
      (await read<Posting>(p, false)).filter(
        (r) =>
          r.g === c.g && (c.national || q.cityCodes.has(r.local_government_code)) && usable(q, r),
      ),
    );
  });
  return (await Promise.all(reads)).flat();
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
 * (茨城県庁 → 茨城県) は 1 文字違いでも見ない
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
    // 商号の先頭が入力と同じ法人 (prefix_rank の prefix) があれば、入力はその法人の末尾が欠けた名前と読める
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

/** 正引きで 1 社に絞れないときに使う、編集距離を単位とした候補順位の重み */
const CANDIDATE_WEIGHTS = {
  prefixDistance: 0.75,
  cityMismatch: 1,
  legalFormMismatch: 0.5,
  exactFormerName: -0.25,
  townMatch: -1,
};
/** town_match: 照合判定に使う比較順で、町字まで合う法人を前に並べる編集距離の数 */
const TOWN_BONUS = 1;

const candidateCost = (q: Query, r: Ranked & { legal: boolean }): number => {
  const name = r.label === "prefix" ? CANDIDATE_WEIGHTS.prefixDistance : r.ed;
  const city =
    q.on("city_rank") && q.cityCodes.size > 0 && !r.cityOk ? CANDIDATE_WEIGHTS.cityMismatch : 0;
  const legalForm = r.legal ? 0 : CANDIDATE_WEIGHTS.legalFormMismatch;
  const formerName = r.ed === 0 && r.p.former ? CANDIDATE_WEIGHTS.exactFormerName : 0;
  const town = townOk(q, r.p) ? CANDIDATE_WEIGHTS.townMatch : 0;
  return name + city + legalForm + formerName + town;
};

/** bigram の索引で見つけた近い商号を候補に並べた応答 */
const answerByFuzzy = (
  q: Query,
  cityOf: ReadonlyMap<string, City>,
  exact: readonly Row[],
  chosen: readonly Chosen[],
  rows: readonly Posting[],
  owner: Owner | null,
): Answer => {
  const idf = new Map(chosen.map((c) => [c.g, c.idf]));
  const nationalGrams = new Set(chosen.filter((c) => c.national).map((c) => c.g));
  // same_name_candidates: 商号が同じ法人は、引いた bigram をすべて持つ行として全国の候補に加える
  // (住所が無く、共通の bigram しか持たない商号でも、同じ商号の法人を候補に並べるため)
  const sameName = q.on("same_name_candidates")
    ? exact.flatMap((p) => chosen.map((c) => ({ ...p, g: c.g })))
    : [];
  const national = topByScore(
    [...rows.filter((p) => nationalGrams.has(p.g)), ...sameName],
    idf,
    q.core,
  );
  const local = topByScore(
    rows.filter((p) => q.on("city_search") && q.cityCodes.has(p.local_government_code)),
    idf,
    q.core,
  );
  // 照合判定と、同じ法人のどの商号を残すかには従来の比較順を使う。
  const penalty = (cityOk: boolean) => (cityOk || !q.on("city_rank") ? 0 : 2);
  // town_match: 町字まで合う法人は、編集距離 TOWN_BONUS 分だけ前に並べる
  const bonus = (p: Row) => (townOk(q, p) ? TOWN_BONUS : 0);
  // prefix_rank: 入力が商号の先頭と一致して後ろに文字が続く候補は、編集距離 1 として並べる。
  // 同じ順位の中では編集距離の短い候補を先にする
  const prefixed = (p: Row) =>
    q.on("prefix_rank") && p.core.length > q.core.length && p.core.startsWith(q.core);
  const rankEd = (r: { p: Row; ed: number }) => (prefixed(r.p) ? Math.min(r.ed, 1) : r.ed);
  const byKey = new Map([...rows, ...sameName].map((p) => [rowKey(p), p]));
  const sorted = [...new Set([...national.keys(), ...local.keys()])]
    .flatMap((key) => {
      const p = byKey.get(key);
      if (!p) return [];
      const score = Math.max(national.get(key) ?? 0, local.get(key) ?? 0);
      return [
        {
          p,
          score,
          ed: levenshtein(q.core, p.core),
          cityOk: q.cityOk(p),
          legal: q.legalOk(p),
          ...(prefixed(p) ? { label: "prefix" } : {}),
        },
      ];
    })
    .sort(
      (a, b) =>
        rankEd(a) + penalty(a.cityOk) - bonus(a.p) - (rankEd(b) + penalty(b.cityOk) - bonus(b.p)) ||
        a.ed - b.ed ||
        Number(b.legal) - Number(a.legal) ||
        currentFirst(a.p, b.p) ||
        b.score - a.score ||
        a.p.legal_entity_number.localeCompare(b.p.legal_entity_number),
    );
  // 今の商号と旧商号の両方で候補になった法人は、前に並んだ方だけを残す
  const ranked = firstPerCompany(sorted, (r) => r.p);
  const top = ranked[0];
  const sameCount = chosen.length > 0 || exact.length > 0 ? sameOf(q, exact).length : null;
  const byOwner = owner === null ? null : ownerAnswer(q, cityOf, owner, exact, ranked);
  if (byOwner) return byOwner;
  // town_match: 町字が違い、近い商号 (1 文字違いまで) に町字の合う法人があれば、商号が同じでも 1 件に決めない
  const townRival =
    top !== undefined &&
    townMismatch(q, top.p) &&
    ranked.some((r) => r !== top && r.ed <= 1 && townOk(q, r.p));
  const isExact =
    top !== undefined && top.ed === 0 && top.legal && cityMatches(q, top.p) && !townRival;
  // 商号が同じ条件の法人が 1 件なら matched (ふつうは answerByExact で答えている)、複数なら ambiguous
  const status: Status = isExact
    ? sameCount === 1
      ? "matched"
      : "ambiguous"
    : ranked.length > 0
      ? "candidates"
      : "not_found";
  const displayed =
    status === "candidates" && q.on("candidate_weights")
      ? ranked
          .map((r) => ({ r, cost: candidateCost(q, r) }))
          .sort((a, b) => a.cost - b.cost)
          .map(({ r }) => r)
      : ranked;
  return answerOf(q, cityOf, status, sameCount, displayed);
};

/**
 * 正引き。まず商号が同じ法人を引き、それで答えが決まらない問い合わせだけ bigram の索引で近い商号を検索する。
 * 複数の問い合わせは並べて読む (同じファイルは 1 回だけ読む)。応答は inputs と同じ順
 */
export const forwardMany = async (
  read: RowReader,
  cities: readonly City[],
  inputs: readonly Input[],
  off: ReadonlySet<Rule> = new Set(),
): Promise<Answer[]> => {
  const queries = inputs.map((input) => queryOf(input, cities, off));
  // prefix_owner の候補: 入力に法人格が無く、先頭が法人の商号か機関の名前のもの。
  // 入力の全体と商号が同じ法人があれば ownerAnswer は使わないので、先頭の商号のファイルを読まない
  const ownerOfQuery = async (q: Query, exact: readonly Row[]): Promise<Owner | null> => {
    if (!q.on("prefix_owner") || q.lf !== null || exact.length > 0) return null;
    return ownerOf(q.core, await loadPublicBodies(read), read, (p) => usable(q, p));
  };
  const cityOf = new Map(cities.map((c) => [c.local_government_code, c]));
  const exact = await Promise.all(
    queries.map(async (q) =>
      q.core === ""
        ? []
        : (await read<Row>(exactPath(q.core))).filter((p) => p.core === q.core && usable(q, p)),
    ),
  );
  const answers = queries.map((q, i) => answerByExact(q, cityOf, exact[i]));
  const rest = queries.flatMap((_, i) => (answers[i] === null ? [i] : []));
  // 近い商号の検索は FUZZY_CONCURRENCY 件ずつ進める (1 件で数 MB を読むので、全部を並べるとメモリが足りない)
  await Promise.all(
    Array.from({ length: FUZZY_CONCURRENCY }, async () => {
      for (let i = rest.shift(); i !== undefined; i = rest.shift()) {
        const q = queries[i];
        // 先頭の持ち主は bigram の索引と関係なく求まるので、並べて読む
        const [{ chosen, rows }, owner] = await Promise.all([
          chooseGrams(q, read).then(async (chosen) => ({
            chosen,
            rows: await postingsOf(q, chosen, read),
          })),
          ownerOfQuery(q, exact[i]),
        ]);
        answers[i] = answerByFuzzy(q, cityOf, exact[i], chosen, rows, owner);
      }
    }),
  );
  return answers.map((a, i) => a ?? answerByFuzzy(queries[i], cityOf, exact[i], [], [], null));
};

/** 1 件の正引き */
export const forward = async (
  read: RowReader,
  cities: readonly City[],
  input: Input,
  off: ReadonlySet<Rule> = new Set(),
): Promise<Answer> => (await forwardMany(read, cities, [input], off))[0];

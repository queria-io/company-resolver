// bigram の索引で近い商号を探す。引く語の選び方と一致度の計算を決める
import type { Client } from "./assets";
import type { Row } from "./forward";

/** 1 件の検索で引く語の数と、全国で探す語の累積文書数の上限。sdb.config.ts はファイルの分け方を決めるのに使う */
export const nameSearch = { termsPerQuery: 8, unfilteredDf: 10_000 } as const;

export type TextMatch = { row: Row; score: number };
export type TextCandidates = {
  /** 全国から探した商号 */
  unfiltered: readonly TextMatch[];
  /** 住所の市区町村の中から探した商号。市区町村が分からなければ unfiltered と同じ */
  filtered: readonly TextMatch[];
  /** 選んだ語がすべて一致したときの一致度。索引にある語が無ければ null */
  queryScore: number | null;
};

/**
 * 出現する法人が少ない順に語を選び、語を含む商号を一致度 (一致した語の IDF の和) と一緒に返す。
 * 全国では累積文書数の上限に収まる語だけを引く。市区町村が分かれば、選んだ語をすべてその市区町村の中で引く
 */
export async function nameCandidates(
  index: Client["exact_names"]["byText"],
  core: string,
  /** former が false のときは、旧商号の行を除く */
  { cities, former }: { cities: readonly string[]; former: boolean },
): Promise<TextCandidates> {
  const selected = (await index.terms(core))
    .sort((a, b) => a.df - b.df || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
    .slice(0, nameSearch.termsPerQuery);
  let total = 0;
  const nationwide = selected.filter((term) => (total += term.df) <= nameSearch.unfilteredDf);
  const score = (terms: typeof selected) => terms.reduce((sum, term) => sum + term.idf, 0);
  const read = async (terms: typeof selected, codes?: readonly string[]) =>
    (await index.matches(terms, codes && { where: { local_government_code: codes } }))
      .filter((hit) => former || !hit.row.former)
      .map((hit) => ({ row: hit.row, score: score(hit.terms) }));
  const [unfiltered, local] = await Promise.all([
    read(nationwide),
    cities.length ? read(selected, cities) : null,
  ]);
  return {
    unfiltered,
    filtered: local ?? unfiltered,
    queryScore: selected.length ? score(selected) : null,
  };
}

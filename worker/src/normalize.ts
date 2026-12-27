// 商号の正規化。dbt のマクロ (macros/normalize.sql) と同じ規則にする (索引はそのマクロで作るため)

const LEGAL_FORMS = [
  ["株式会社", "(株)"],
  ["有限会社", "(有)"],
  ["合同会社", "(同)"],
  ["合資会社", "(資)"],
  ["合名会社", "(名)"],
] as const;

const LEGAL_FORM_PATTERN = /株式会社|有限会社|合同会社|合資会社|合名会社|\((株|有|同|資|名)\)/g;
// 空白・中黒・ハイフン類。空白は normalize.sql (RE2 の \s) と同じ ASCII の空白だけにする
const SEPARATORS = /[\t\n\f\r ・‐―−–—-]/g;
// 商業登記では小書きの仮名を使えないため、大きい仮名に揃える
const SMALL_KANA = "ァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎ";
const LARGE_KANA = "アイウエオツヤユヨワカケあいうえおつやゆよわ";

export const nfkc = (s: string): string => s.normalize("NFKC");

/** 〒 と郵便番号 (NFKC と空白の除去を済ませた住所の先頭) */
const POSTAL_CODE = /^〒?\d{3}[-‐−–]?\d{4}/;

/** 住所の正規化: NFKC で揃え、空白と先頭の郵便番号を除く (「〒100-0014 東京都 千代田区」は「東京都千代田区」) */
export const normalizeAddress = (address: string): string =>
  nfkc(address).replace(/\s/g, "").replace(POSTAL_CODE, "");

/** 商号に含まれる法人格。無ければ null (NFKC 済みの文字列を受け取る) */
export const legalForm = (name: string): string | null =>
  LEGAL_FORMS.find(([full, short]) => name.includes(full) || name.includes(short))?.[0] ?? null;

const largeKana = (s: string): string =>
  Array.from(s, (c) => {
    const i = SMALL_KANA.indexOf(c);
    return i < 0 ? c : LARGE_KANA[i];
  }).join("");

/** 法人格と区切りの記号を除いた商号の本体 (NFKC 済みの文字列を受け取る) */
export const coreName = (name: string): string =>
  largeKana(name.replace(LEGAL_FORM_PATTERN, "").replace(SEPARATORS, "").toUpperCase());

/**
 * 候補の検索 (/v1/autocomplete) の文字列: 商号の本体の平仮名を片仮名にする (macros/normalize.sql の kana_key)。
 * 平仮名の入力でも、片仮名の商号とフリガナを引けるようにする
 */
export const kanaKey = (name: string): string =>
  Array.from(coreName(nfkc(name)), (c) => {
    const code = c.codePointAt(0) ?? 0;
    return code >= 0x3041 && code <= 0x3096 ? String.fromCodePoint(code + 0x60) : c;
  }).join("");

/** 文字単位の編集距離 */
export const levenshtein = (a: string, b: string): number => {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 0; i < x.length; i++) {
    const row = [i + 1];
    for (let j = 0; j < y.length; j++) {
      row.push(Math.min(prev[j + 1] + 1, row[j] + 1, prev[j] + (x[i] === y[j] ? 0 : 1)));
    }
    prev = row;
  }
  return prev[y.length];
};

/** 町字の終わり: 最初の数字か、漢数字の丁目 */
const TOWN_END = /[0-9]|[一二三四五六七八九十ニ]+丁目/;
/** 町字の番号の数。素数にする (lib/company_text.py の TOWN_KEYS と同じ値) */
const TOWN_KEYS = 65521;

/**
 * 市区町村より後ろの住所の先頭の町字の番号 (lib/company_text.py の town_of)。大字・字を除き、
 * 仮名を大きい片仮名に揃えてから生成側と同じ町字番号にする。索引の分割関数とは独立させる。町字が無ければ null
 */
export const townOf = (rest: string): number | null => {
  const s = nfkc(rest).replace(/\s/g, "");
  const end = s.search(TOWN_END);
  const town = largeKana(
    Array.from((end < 0 ? s : s.slice(0, end)).replace(/大字|字/g, ""), (c) => {
      const code = c.codePointAt(0) ?? 0;
      return code >= 0x3041 && code <= 0x3096 ? String.fromCodePoint(code + 0x60) : c;
    }).join(""),
  );
  if (!town) return null;
  let h = 0;
  for (const c of town) h = (h * 131 + c.codePointAt(0)!) % TOWN_KEYS;
  return h;
};

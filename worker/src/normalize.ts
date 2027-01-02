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

// 市区町村名の表記揺れ (小書きの仮名 ヶ/ケ と旧字体・異体字・常用漢字の 1 文字対 1 文字の変換表)。
// UTF-16 の文字数を変えないため、住所から市区町村を除いた位置の計算がそのまま合う
const CITY_VARIANT_PAIRS = [
  "ヶケ",
  "竈釜",
  "竃釜",
  "諫諌",
  "惠恵",
  "糟粕",
  "鰺鯵",
  "檜桧",
  "條条",
  "檮梼",
  "﨑崎",
  "髙高",
  "曾曽",
  "蘆芦",
  "龍竜",
  "籠篭",
  "嶋島",
  "澤沢",
  "櫻桜",
  "濱浜",
  "廣広",
  "國国",
  "鹽塩",
  "禮礼",
  "瀦潴",
  "驒騨",
  "龜亀",
  "豫予",
  "邊辺",
  "邉辺",
  "齋斎",
  "齊斎",
  "禰祢",
  "實実",
  "會会",
  "壽寿",
  "與与",
  "驛駅",
  "萬万",
  "德徳",
  "黑黒",
  "增増",
  "橫横",
  "榮栄",
  "關関",
  "瀧滝",
  "藝芸",
  "氣気",
  "豐豊",
  "稻稲",
  "傳伝",
  "點点",
  "鐵鉄",
  "寶宝",
  "眞真",
  "圓円",
  "淺浅",
  "澁渋",
  "彌弥",
  "遙遥",
  "樂楽",
  "戶戸",
  "鷗鴎",
  "瀨瀬",
  "縣県",
  "灣湾",
  "峽峡",
  "搖揺",
  "餘余",
  "靜静",
  "亞亜",
  "佛仏",
  "劍剣",
  "劔剣",
  "區区",
  "雙双",
  "臺台",
  "壯壮",
  "壹壱",
  "奧奥",
  "當当",
  "拂払",
  "來来",
  "淸清",
  "溫温",
  "狹狭",
  "產産",
  "發発",
  "穗穂",
  "綠緑",
  "總総",
  "莊荘",
  "藏蔵",
  "讀読",
  "賣売",
  "輕軽",
  "隱隠",
] as const;
const CITY_VARIANT_MAP = new Map<string, string>(
  CITY_VARIANT_PAIRS.map(([from, to]) => [from, to]),
);
const CITY_VARIANT_PATTERN = new RegExp(
  `[${CITY_VARIANT_PAIRS.map(([from]) => from).join("")}]`,
  "g",
);

/** 市区町村名の照合用に、小書きの仮名 (ヶ→ケ) と旧字体・異体字を揃える (文字列長は不変) */
export const normalizeCity = (text: string): string =>
  CITY_VARIANT_PATTERN.test(text)
    ? text.replace(CITY_VARIANT_PATTERN, (ch) => CITY_VARIANT_MAP.get(ch) ?? ch)
    : text;

export const nfkc = (s: string): string => s.normalize("NFKC");

/** 〒 と郵便番号 (NFKC と空白の除去を済ませた住所の先頭) */
const POSTAL_CODE = /^〒?\d{3}[-‐−–]?\d{4}/;

/** 住所の正規化: NFKC で揃え、空白と先頭の郵便番号を除く (「〒100-0014 東京都 千代田区」は「東京都千代田区」) */
export const normalizeAddress = (address: string): string =>
  nfkc(address).replace(/\s/g, "").replace(POSTAL_CODE, "");

/** 商号に含まれる法人格。無ければ null (NFKC 済みの文字列を受け取る) */
export const legalForm = (name: string): string | null =>
  LEGAL_FORMS.find(([full, short]) => name.includes(full) || name.includes(short))?.[0] ?? null;

/** 法人格が 1 つだけなら、その直前までの商号を返す。前株などは空文字。 */
export const beforeLegalForm = (name: string): string | null => {
  const [form, next] = name.matchAll(LEGAL_FORM_PATTERN);
  return form && !next ? coreName(name.slice(0, form.index)) : null;
};

const largeKana = (s: string): string =>
  Array.from(s, (c) => {
    const i = SMALL_KANA.indexOf(c);
    return i < 0 ? c : LARGE_KANA[i];
  }).join("");

/** 法人格と区切りの記号を除いた商号の本体 (NFKC 済みの文字列を受け取る) */
export const coreName = (name: string): string =>
  largeKana(name.replace(LEGAL_FORM_PATTERN, "").replace(SEPARATORS, "").toUpperCase());

// 索引は会社以外の法人格を商号に残している。入力だけを正式な接頭辞に揃え、
// 「(社)」「(財)」のように複数の法人格を指す略記は展開しない。
const ORGANIZATION_ALIASES = new Map([
  ["(医)", "医療法人"],
  ["(医社)", "医療法人社団"],
  ["(医財)", "医療法人財団"],
  ["(学)", "学校法人"],
  ["(福)", "社会福祉法人"],
  ["(社福)", "社会福祉法人"],
  ["(一社)", "一般社団法人"],
  ["(一財)", "一般財団法人"],
  ["(公財)", "公益財団法人"],
]);

export const inputCore = (name: string): string => {
  const core = coreName(name);
  if (!core.startsWith("(")) return core;
  const prefix = core.slice(0, core.indexOf(")") + 1);
  const full = ORGANIZATION_ALIASES.get(prefix);
  return full && core.length > prefix.length && !legalForm(name)
    ? full + core.slice(prefix.length)
    : core;
};

// 長い接頭辞から比べ、医療法人社団と医療法人財団などを区別する。
const ORGANIZATION_PREFIX =
  /^(社会医療法人|医療法人社団|医療法人財団|医療法人|学校法人|社会福祉法人|NPO法人|特定非営利活動法人|一般社団法人|一般財団法人|公益社団法人|公益財団法人)/u;

export const organizationForm = (core: string): string | null =>
  ORGANIZATION_PREFIX.exec(core)?.[0] ?? null;

/**
 * 候補の検索 (/v1/autocomplete) の文字列: 商号の本体の平仮名を片仮名にする (macros/normalize.sql の kana_key)。
 * 平仮名の入力でも、片仮名の商号とフリガナを引けるようにする
 */
export const kanaKey = (name: string): string =>
  Array.from(inputCore(nfkc(name)), (c) => {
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

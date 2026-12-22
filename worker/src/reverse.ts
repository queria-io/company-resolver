// 法人番号から法人を返す。索引は models/reverse/mart/companies.sql の dbt のモデル
import { type OnRead, type OpenOptions, openParquet, readWhere } from "@queria-io/fdl";

import { type Index, shardFiles } from "./source";

type Day = Date | string | null;

export type FormerName = { name: string; until: string | null };
export type FormerAddress = {
  prefecture: string | null;
  city: string | null;
  street_number: string | null;
  local_government_code: string | null;
  until: string | null;
};
/** 表の旧所在地の行の列 (応答の FormerAddress に写す) */
type FormerAddressRow = {
  prefecture: string | null;
  city_and_county: string | null;
  street_number: string | null;
  local_government_code: string | null;
  until: Day;
};

/** 適格請求書発行事業者の登録。状態は as_of (国税庁の配布ファイルの作成日) の時点 */
export type Invoice = {
  /** T + 法人番号 */
  registration_number: string;
  /** registered は登録中、scheduled は登録の日が未到来、expired は失効、revoked は取消 */
  status: "registered" | "scheduled" | "expired" | "revoked";
  registration_date: string | null;
  expire_date: string | null;
  disposal_date: string | null;
  as_of: string | null;
};

type InvoiceRow = Omit<Invoice, "registration_date" | "expire_date" | "disposal_date" | "as_of"> & {
  registration_date: Day;
  expire_date: Day;
  disposal_date: Day;
  as_of: Day;
};

export type Company = {
  legal_entity_number: string;
  /** closed は登記記録が閉鎖された法人 (清算の結了・合併による解散など) */
  status: "active" | "closed";
  name: string;
  furigana: string | null;
  /** 法人種別 (国税庁の法人番号公表サイトのコード。301 は株式会社) */
  kind: string;
  /** 本店所在地の郵便番号 (7 桁)。前の索引には無い */
  postal_code: string | null;
  prefecture: string | null;
  city: string | null;
  street_number: string | null;
  local_government_code: string | null;
  /** 法人番号の指定年月日 (YYYY-MM-DD) */
  assignment_date: string | null;
  close_date: string | null;
  /** 閉鎖の事由のコード。01 は清算の結了等、11 は合併による解散等、21 は登記官による閉鎖、31 はその他の清算の結了等 */
  close_cause: string | null;
  /** 合併で解散した法人の承継先の法人番号 */
  successor_legal_entity_number: string | null;
  /** 旧商号。古い順。until はその商号でなくなった日 */
  former_names: FormerName[];
  /** 旧所在地。古い順。until はその所在地でなくなった日 */
  former_addresses: FormerAddress[];
  /** 適格請求書発行事業者の登録。登録したことのない法人は null */
  invoice: Invoice | null;
};

type Row = {
  legal_entity_number: string;
  name: string;
  furigana: string | null;
  kind: string;
  postal_code?: string | null;
  prefecture: string | null;
  city_and_county: string | null;
  street_number: string | null;
  local_government_code: string | null;
  assignment_date: Day;
  close_date: Day;
  close_cause: string | null;
  successor_legal_entity_number: string | null;
  former_names: { name: string; until: Day }[] | null;
  former_addresses: FormerAddressRow[] | null;
  invoice?: InvoiceRow | null;
};

const COLUMNS: (keyof Row)[] = [
  "legal_entity_number",
  "name",
  "furigana",
  "kind",
  "postal_code",
  "prefecture",
  "city_and_county",
  "street_number",
  "local_government_code",
  "assignment_date",
  "close_date",
  "close_cause",
  "successor_legal_entity_number",
  "former_names",
  "former_addresses",
  "invoice",
];

/** 法人番号は 13 桁の数字 */
export const isLegalEntityNumber = (s: string): boolean => /^\d{13}$/.test(s);

const toDate = (d: Day): string | null =>
  d === null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d);

const toCompany = ({
  prefecture,
  city_and_county,
  assignment_date,
  close_date,
  former_names,
  former_addresses,
  invoice,
  ...rest
}: Row): Company => ({
  legal_entity_number: rest.legal_entity_number,
  status: close_date === null ? "active" : "closed",
  name: rest.name,
  furigana: rest.furigana,
  kind: rest.kind,
  postal_code: rest.postal_code ?? null,
  prefecture,
  city: city_and_county,
  street_number: rest.street_number,
  local_government_code: rest.local_government_code,
  assignment_date: toDate(assignment_date),
  close_date: toDate(close_date),
  close_cause: rest.close_cause,
  successor_legal_entity_number: rest.successor_legal_entity_number,
  former_names: (former_names ?? []).map((f) => ({ ...f, until: toDate(f.until) })),
  former_addresses: (former_addresses ?? []).map((f) => ({
    prefecture: f.prefecture,
    city: f.city_and_county,
    street_number: f.street_number,
    local_government_code: f.local_government_code,
    until: toDate(f.until),
  })),
  // 登録の無い法人の struct は hyparquet が undefined で返す
  invoice: invoice
    ? {
        ...invoice,
        registration_date: toDate(invoice.registration_date),
        expire_date: toDate(invoice.expire_date),
        disposal_date: toDate(invoice.disposal_date),
        as_of: toDate(invoice.as_of),
      }
    : null,
});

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

/**
 * 法人番号の下 3 桁 (shard) のファイルを開き、行グループの legal_entity_number の最小・最大で選んだ行グループだけを読む。
 * フッターは options.cache に覚えておけば、2 回目からは行グループの 1 回だけを読む
 */
export const reverse = async (
  index: Index,
  legalEntityNumber: string,
  options: OpenOptions = {},
): Promise<Company | null> => {
  const rows = await Promise.all(
    shardFiles(index, "reverse.companies", legalEntityNumber.slice(-3)).map(async (ref) => {
      const bytes = ref.bytes ?? (await sizeOf(index, ref.key, options.onRead));
      // 索引が指すファイルが無いのは索引の誤り。法人が無いとき (404) と区別し、FDL の読み方と同じくエラーにする
      if (bytes === null) throw new Error(`not found: ${ref.key}`);
      // rows は読む範囲に使わない (行グループの行数はフッターから取る)
      const file = await openParquet(index.store, { ...ref, rows: 0, bytes }, options);
      return readWhere<Row>(file, "legal_entity_number", legalEntityNumber, COLUMNS);
    }),
  );
  const row = rows.flat()[0];
  return row ? toCompany(row) : null;
};

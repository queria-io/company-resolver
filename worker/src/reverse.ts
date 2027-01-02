// 法人番号から法人を返す。索引は静的アセットの companies (sdb.config.ts)。元の表は models/reverse/mart/companies.sql
import type { Client } from "./assets";
import type { Rows } from "./sdb.generated";

export type FormerName = { name: string; until: string | null };
export type FormerAddress = {
  prefecture: string | null;
  city: string | null;
  street_number: string | null;
  local_government_code: string | null;
  until: string | null;
};
/** 索引の旧所在地 (応答の FormerAddress に写す) */
type FormerAddressRow = Omit<FormerAddress, "city"> & { city_and_county: string | null };

/** 適格請求書発行事業者の登録。状態は as_of (取り込んだ国税庁データの基準日) の時点 */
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

export type Company = {
  legal_entity_number: string;
  /** closed は登記記録が閉鎖された法人 (清算の結了・合併による解散など) */
  status: "active" | "closed";
  /** 国税庁のデータに商号が無い法人は null */
  name: string | null;
  furigana: string | null;
  /** 法人種別 (国税庁の法人番号公表サイトのコード。301 は株式会社)。無い法人は null */
  kind: string | null;
  /** 本店所在地の郵便番号 (7 桁) */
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
  /** 適格請求書発行事業者の登録。法人番号に対応する情報がない場合は null。未登録や失効を意味しません */
  invoice: Invoice | null;
};

/** 法人番号は 13 桁の数字 */
export const isLegalEntityNumber = (s: string): boolean => /^\d{13}$/.test(s);

export const toDate = (d: Date | null): string | null => d?.toISOString().slice(0, 10) ?? null;

/** 索引では、旧商号・旧所在地・インボイスを JSON の文字列で持つ (scripts/company-source.ts) */
const parse = <T>(json: string | null): T | null => (json === null ? null : JSON.parse(json));

const toCompany = (row: Rows["companies"]): Company => ({
  legal_entity_number: row.legal_entity_number,
  status: row.close_date === null ? "active" : "closed",
  name: row.name,
  furigana: row.furigana,
  kind: row.kind,
  postal_code: row.postal_code,
  prefecture: row.prefecture,
  city: row.city_and_county,
  street_number: row.street_number,
  local_government_code: row.local_government_code,
  assignment_date: toDate(row.assignment_date),
  close_date: toDate(row.close_date),
  close_cause: row.close_cause,
  successor_legal_entity_number: row.successor_legal_entity_number,
  former_names: parse<FormerName[]>(row.former_names) ?? [],
  former_addresses: (parse<FormerAddressRow[]>(row.former_addresses) ?? []).map(
    ({ city_and_county, ...address }) => ({ ...address, city: city_and_county }),
  ),
  invoice: parse<Invoice>(row.invoice),
});

export const reverse = async (db: Client, legalEntityNumber: string): Promise<Company | null> => {
  const [row] = await db.companies.byNumber(legalEntityNumber);
  return row ? toCompany(row) : null;
};

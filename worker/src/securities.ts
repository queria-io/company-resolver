// 証券コード (日本) とティッカー (米国) から、その国の会社の ID を引く。索引は models/reverse/mart/securities.sql
import { type OpenOptions, openParquet, readWhere } from "@queria-io/fdl-js";

import { sizeOf } from "./reverse";
import type { Index } from "./source";

export const COUNTRIES = ["JP", "US"] as const;
export type Country = (typeof COUNTRIES)[number];

/** id は日本は法人番号、米国は SEC の CIK (10 桁)。exchange は米国だけ */
export type Security = { id: string; name: string; exchange: string | null };

type Row = Security & { country: string };

/**
 * 表の書き方にそろえる。日本は EDINET の 5 桁 (4 桁の証券コードは末尾に 0 を足す)、
 * 米国は SEC の書き方 (クラスの区切りは「-」。BRK.B と BRK/B は BRK-B)。形が合わなければ null
 */
export const normalizeCode = (country: Country, code: string): string | null => {
  const c = code.trim().toUpperCase();
  if (country === "JP") {
    if (/^[0-9A-Z]{4}$/.test(c)) return `${c}0`;
    return /^[0-9A-Z]{5}$/.test(c) ? c : null;
  }
  const t = c.replace(/[./]/g, "-");
  return /^[A-Z0-9][A-Z0-9-]{0,14}$/.test(t) ? t : null;
};

/** code の行グループだけを読み、その国の行を返す。同じティッカーを 2 社が持つことがあるので配列 */
export const securities = async (
  index: Index,
  country: Country,
  code: string,
  options: OpenOptions = {},
): Promise<Security[]> => {
  const files = index.tables["reverse.securities"];
  // 表の無いバージョン (表を足す前の索引や、古いままのセルフホストのバケット) は、コードが無いとき (404) と区別してエラーにする
  if (files.length === 0) throw new Error("reverse.securities has no files");
  const rows = await Promise.all(
    files.map(async (ref) => {
      const bytes = ref.bytes ?? (await sizeOf(index, ref.key, options.onRead));
      if (bytes === null) throw new Error(`not found: ${ref.key}`);
      const file = await openParquet(index.store, { ...ref, rows: 0, bytes }, options);
      return readWhere<Row>(file, "code", code, ["country", "id", "name", "exchange"]);
    }),
  );
  return rows
    .flat()
    .filter((r) => r.country === country)
    .map(({ id, name, exchange }) => ({ id, name, exchange: exchange ?? null }));
};

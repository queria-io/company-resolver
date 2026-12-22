// CSV (RFC 4180) の読み書き。大きなファイルを丸ごとメモリに載せないよう、読みは分割された文字列を順に受けて行を返す

/** CSV の形の誤り (閉じていない引用符など) */
export class CsvError extends Error {}

/**
 * 分割された CSV の文字列から行を順に返す。引用符の中の区切り・改行・二重の引用符を扱い、先頭の BOM を除く。
 * 引用符が閉じないまま終わったときは CsvError を投げる (残りの全体を 1 つの値として読まない)
 */
export async function* parseCsv(chunks: AsyncIterable<string>): AsyncGenerator<string[]> {
  let field = "";
  let row: string[] = [];
  let quoted = false;
  // 引用符の中で " を読んだ直後 (次が " なら文字の "、それ以外なら引用の終わり)
  let quoteSeen = false;
  let start = true;
  let pendingCr = false;
  for await (const chunk of chunks) {
    for (const c of start ? chunk.replace(/^﻿/, "") : chunk) {
      start = false;
      if (pendingCr) {
        pendingCr = false;
        if (c === "\n") continue;
      }
      if (quoted) {
        if (quoteSeen) {
          quoteSeen = false;
          if (c === '"') {
            field += '"';
            continue;
          }
          quoted = false;
        } else if (c === '"') {
          quoteSeen = true;
          continue;
        } else {
          field += c;
          continue;
        }
      }
      if (c === '"' && field === "") quoted = true;
      else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n" || c === "\r") {
        pendingCr = c === "\r";
        row.push(field);
        yield row;
        row = [];
        field = "";
      } else field += c;
    }
  }
  if (quoted && !quoteSeen) throw new CsvError("A quote in the CSV is not closed");
  if (field !== "" || row.length > 0 || quoted) {
    row.push(field);
    yield row;
  }
}

/** 1 行を CSV の 1 行にする (区切り・引用符・改行を含む値は引用符で囲む) */
export const csvLine = (values: readonly (string | number | null)[]): string =>
  values
    .map((v) => {
      const s = v === null ? "" : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    })
    .join(",") + "\r\n";

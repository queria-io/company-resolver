// 応答の出典 (source)。法人番号公表サイト・適格請求書発行事業者公表サイト・EDINET の利用規約は、出典の表示と、加工したときは
// その旨の記載を求めるので、結果を公開するときは attribution を一緒に表示してもらう

/** 索引のデータセット (所有者/名前) */
export const DATASET = "queria/company_resolver";

export const HOUJIN_ATTRIBUTION =
  "出典：国税庁法人番号公表サイト（国税庁）（https://www.houjin-bangou.nta.go.jp/）のデータを Queria が加工して作成";
export const INVOICE_ATTRIBUTION =
  "出典：国税庁適格請求書発行事業者公表サイト（国税庁）（https://www.invoice-kohyo.nta.go.jp/）のデータを Queria が加工して作成";

/** 候補の検索の並び順に、EDINET の提出者と資本金を使う */
export const EDINET_ATTRIBUTION =
  "出典：EDINET（金融庁）（https://disclosure2.edinet-fsa.go.jp/）のデータを Queria が加工して作成";

/** 米国の会社のティッカーと CIK (/v1/securities の country=US) */
export const SEC_ATTRIBUTION =
  "出典：EDGAR（U.S. Securities and Exchange Commission）（https://www.sec.gov/）のデータを Queria が加工して作成";

export type Source = {
  dataset: string;
  version: string | null;
  reverse_version?: string;
  attribution: string;
};

/** version は結果に使った索引のバージョン (データセットのバージョンの ID)。出典は 1 つの文字列にまとめる */
export const sourceOf = (version: string | null, attribution: string[]): Source => ({
  dataset: DATASET,
  version,
  attribution: attribution.join(" / "),
});

/** CSV のように本文に載せられない応答のヘッダ。日本語を書けないので出典は URL エンコードする */
export const sourceHeaders = (source: Source): Record<string, string> => ({
  "X-Data-Version": source.version ?? "",
  ...(source.reverse_version && { "X-Reverse-Data-Version": source.reverse_version }),
  "X-Attribution": encodeURIComponent(source.attribution),
});

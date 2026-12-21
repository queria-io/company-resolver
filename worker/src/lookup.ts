// 逆引きの索引の置き場と、法人番号から法人・証券コードから会社を引く処理。/v1/reverse・/v1/securities とジョブの結果の列が使う
import { cacheApiFooterCache, httpStore, r2Store } from "@queria-io/fdl";

import { type Company, reverse } from "./reverse";
import { type Country, type Security, securities } from "./securities";
import { loadIndex, type LookupSource, type StoreAt } from "./source";

export type DataEnv = {
  /**
   * 索引の置き場の URL。本番は data.queria.io をサービスバインディング
   * (GATEWAY、entrypoint は Internal) で読む。同じゾーンの Worker からは data.queria.io を fetch で読めない
   */
  DATA_URL?: string;
  GATEWAY?: Fetcher;
  /** Queria の API トークン (任意、secret)。公開の URL から読むとき (セルフホスト) に名乗り、data.queria.io の上限をトークンごとにする */
  QUERIA_TOKEN?: string;
  /** テストの索引の置き場。DATA_URL が無いときに読む */
  DATA?: R2Bucket;
  /** 索引の置き場 (DATA_URL か DATA の下)。FDL のリポジトリ (「…/」) か目録 (「….json」)。src/source.ts */
  DATA_SOURCE: string;
};

/**
 * 逆引きのファイルのフッターを拠点のキャッシュに置く。キーは置き場 (store) からのパスなので、置き場と索引のバージョンを
 * キャッシュのキーに含める (別の置き場の同じパスや、目録で同じパスに置き直したファイルのフッターを引かない)
 */
const footers = (source: string, version: string) =>
  cacheApiFooterCache(
    caches.default,
    `https://fdl.invalid/footer/${encodeURIComponent(source)}/${encodeURIComponent(version)}/`,
  );

const storeAt = (env: DataEnv): StoreAt => {
  const { DATA_URL: base, DATA: bucket, GATEWAY: gateway, QUERIA_TOKEN: token } = env;
  if (base) {
    const f = gateway
      ? (input: RequestInfo | URL, init?: RequestInit) => gateway.fetch(input, init)
      : undefined;
    // サービスバインディングで読むときは名乗らない (Internal はトークンを見ない)
    const headers: Record<string, string> =
      !gateway && token ? { Authorization: `Bearer ${token}` } : {};
    return (prefix) => httpStore(base + prefix, { fetch: f as typeof fetch | undefined, headers });
  }
  if (bucket) return (prefix) => r2Store(bucket, prefix);
  throw new Error("DATA_URL is not set");
};

export type Lookup = {
  /** 引いた索引のバージョン */
  version: string;
  company: (legalEntityNumber: string) => Promise<Company | null>;
  securities: (country: Country, code: string) => Promise<Security[]>;
};

/** 逆引きの索引を 1 回だけ開き、法人番号から法人を引く関数を返す */
export const openLookup = async (
  env: DataEnv,
  selection: LookupSource,
  onRead?: (bytes: number) => void,
): Promise<Lookup> => {
  const index = await loadIndex(storeAt(env), env.DATA_SOURCE, selection);
  const cache = footers(env.DATA_SOURCE, index.version);
  return {
    version: index.version,
    company: (legalEntityNumber) => reverse(index, legalEntityNumber, { cache, onRead }),
    securities: (country, code) => securities(index, country, code, { cache, onRead }),
  };
};

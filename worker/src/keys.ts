// API キーの照合。queria.io の照合の Worker (queria-api-keys) を service binding (KEYS) で呼び、
// 無効なキー・登録していない Origin・上限は、データを読む前に断る。
// geocoder・places-search・company-resolver・profile に同じファイルを置く
//
// キーは `key` の問い合わせか `Authorization: Bearer` で受ける。キーなしの呼び出しは試用として
// IP ごとに数える。KEYS が無いとき (pnpm dev・試験) は照合しない

export type KeyCheck = {
  api: string;
  key: string | null;
  origin: string | null;
  ip: string | null;
};

export type KeyCheckResult =
  | { ok: true; tier: "trial" | "free" | "pro" }
  | {
      ok: false;
      status: 401 | 403 | 429;
      code: "invalid_key" | "origin_not_allowed" | "key_suspended" | "rate_limited";
      message: string;
    };

/** queria-api-keys の RPC */
export interface KeyService {
  check(input: KeyCheck): Promise<KeyCheckResult>;
}

/** `key` の問い合わせを先に見て、無ければ `Authorization: Bearer` を見る */
export const keyOf = (request: Request): string | null => {
  const query = new URL(request.url).searchParams.get("key");
  if (query) return query;
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
};

export const checkKey = async (
  keys: KeyService | undefined,
  api: string,
  request: Request,
): Promise<KeyCheckResult> =>
  keys
    ? keys.check({
        api,
        key: keyOf(request),
        origin: request.headers.get("origin"),
        ip: request.headers.get("cf-connecting-ip"),
      })
    : { ok: true, tier: "trial" };

/** 応答のキャッシュの鍵から外す問い合わせ。キーごとに同じ答えを別々に持たない */
export const withoutKey = (url: URL): URL => {
  const copy = new URL(url);
  copy.searchParams.delete("key");
  return copy;
};

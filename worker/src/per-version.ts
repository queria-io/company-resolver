const versions = new WeakMap<object, string | undefined>();

/** client が読む索引のバージョンを記録する */
export const setVersion = (client: object, revision?: string) => versions.set(client, revision);

/**
 * 索引から読んで作る値を、isolate の中で索引のバージョンごとに 1 回だけ作る。
 * 作り終えた値だけを覚える (作っている途中の Promise を別のリクエストに渡すと、渡したリクエストが先に終わったときに
 * 決着しない)。失敗したときと isEmpty のときは覚えない (次の問い合わせで読み直す)
 */
export const perVersion = <C extends object, T>(
  load: (client: C) => Promise<T>,
  isEmpty: (value: T) => boolean = () => false,
) => {
  let kept: { revision: string | undefined; value: T } | undefined;
  return async (client: C): Promise<T> => {
    const revision = versions.get(client);
    if (kept && kept.revision === revision) return kept.value;
    const value = await load(client);
    if (!isEmpty(value)) kept = { revision, value };
    return value;
  };
};

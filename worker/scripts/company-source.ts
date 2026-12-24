import { describeSource, type SourcePlugin } from "static-db-builder/build";

/**
 * 正引きの表 (forward) に、逆引きの法人の表 (reverse.companies) を companies として足す。
 * SDB は 1 つのスキーマの表だけを読み、構造体の列を扱えないので、旧商号・旧所在地・インボイスは JSON の文字列にする
 * (src/reverse.ts が元の形に戻す)
 */
export const withCompanies = (source: SourcePlugin): SourcePlugin => ({
  async snapshot(context) {
    const forward = await source.snapshot({
      ...context,
      requested: context.requested.filter((name) => name !== "companies"),
    });
    const catalog = forward.tables[forward.primary].relation.split(".")[0];
    await context.db.run(`create temp view companies as
      select * exclude (shard) replace (
        to_json(former_names)::varchar as former_names,
        to_json(former_addresses)::varchar as former_addresses,
        to_json(invoice)::varchar as invoice
      ) from ${catalog}.reverse.companies`);
    const schema = await describeSource(context.db, "companies");
    return {
      ...forward,
      tables: { ...forward.tables, companies: { relation: "companies", schema } },
    };
  },
});

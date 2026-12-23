import { schemaKey } from "./logical.js";
import { fileName } from "./planner/layout.js";
import { openTables } from "./parquet-client.js";
export { exact } from "./exact.js";
export { fullText } from "./full-text.js";
export { prefix } from "./prefix.js";
/** Every row of the table, as a search inside parquet(). */
export function allRows(table, options = {}) {
    return {
        logical: table[schemaKey],
        prepare: (name, { rows }) => ({ [name]: rows }),
        tables: (name) => ({
            [name]: { by: "all", order: options.order ?? [] },
        }),
        bind: (db, name, read) => () => db.all(read, name),
    };
}
export function parquet(table, indexes = {}, 
/** Prefix for file names, so that two tables can use the same search name. */
{ namespace } = {}) {
    const physical = (key) => (namespace ? fileName(namespace) + "_" + key : key);
    const logical = table[schemaKey];
    const entries = Object.entries(indexes);
    for (const [key, index] of entries) {
        fileName(key);
        if (index.logical && index.logical !== logical)
            throw Error("Index belongs to a different table: " + key);
    }
    return {
        logical,
        indexes,
        openTables,
        features: Object.assign({}, ...entries.map(([, index]) => index.features)),
        tables(name) {
            const tables = Object.create(null);
            if (!entries.length)
                tables[name] = { by: "all", order: [] };
            for (const [key, index] of entries) {
                for (const [id, access] of Object.entries(index.tables(physical(key)))) {
                    if (Object.hasOwn(tables, id))
                        throw Error("duplicate table " + id);
                    tables[id] = access;
                }
            }
            return tables;
        },
        async prepare(name, ctx) {
            if (!entries.length)
                return { [name]: ctx.rows };
            const result = Object.create(null);
            for (const [key, index] of entries)
                Object.assign(result, await index.prepare(physical(key), ctx));
            return result;
        },
        bind(db, name, read, stream) {
            return (entries.length
                ? Object.fromEntries(entries.map(([key, index]) => [key, index.bind(db, physical(key), read, stream)]))
                : { all: () => db.all(read, name) });
        },
    };
}

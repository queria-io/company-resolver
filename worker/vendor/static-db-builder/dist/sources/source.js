import { identifier } from "../planner/layout.js";
import { describe } from "../source-schema.js";
import { legacyFiles } from "./files.js";
export function catalogSource(input) {
    return {
        async snapshot({ db, schema, table, requested }) {
            if (!table)
                throw Error("missing table or schema");
            if (/^ducklake:https?:/i.test(input.catalog))
                await db.run("INSTALL ducklake; LOAD ducklake; INSTALL httpfs; LOAD httpfs");
            await db.run(`ATTACH '${input.catalog.replaceAll("'", "''")}' AS c (READ_ONLY)`);
            const found = await db.runAndReadAll(`select table_name from information_schema.tables where table_catalog='c' and table_schema='${identifier(schema)}'`);
            const available = new Set(found.getRows().map(([name]) => String(name)));
            const tables = Object.create(null);
            for (const name of new Set([table, ...requested])) {
                if (!available.has(name))
                    continue;
                const relation = `c."${schema}"."${identifier(name)}"`;
                tables[name] = { relation, schema: await describe(db, relation) };
            }
            return { version: input.version, createdAt: input.createdAt, primary: table, tables };
        },
    };
}
// The catalog and explicit-version file APIs predate the plugin contract.
export async function plugin(source) {
    if ("snapshot" in source)
        return source;
    const input = typeof source === "function" ? await source() : source;
    if (!input.version || ("catalog" in input && !input.catalog))
        throw Error("missing catalog or version");
    return "files" in input ? legacyFiles(input) : catalogSource(input);
}

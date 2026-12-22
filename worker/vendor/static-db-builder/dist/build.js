import { DuckDBInstance } from "@duckdb/node-api";
import { splitIndexes } from "./engine.js";
import { verifySource } from "./source-schema.js";
import { contracts } from "./contracts.js";
import { build as buildTables } from "./tables.js";
import { identifier } from "./planner/layout.js";
import { resolve } from "node:path";
import { prefix } from "./target.js";
import { plan, readPlanner } from "./planner/plan.js";
import { prepareIndexes } from "./prepare.js";
import { defaultPlanner as write } from "./planner/write.js";
export const defaultPlanner = { ...readPlanner, write };
export { buildProject } from "./project.js";
import { checkSearch } from "./queries.js";
export { httpPublished } from "./queries.js";
import { plugin } from "./sources/source.js";
export { describe as describeSource } from "./source-schema.js";
export { fdl } from "./sources/fdl.js";
export { csv, parquet } from "./sources/files.js";
// Keep the existing connection-based API for callers with their own preparation.
export function build(...args) {
    return args.length === 1 ? configured(args[0]) : buildTables(...args);
}
export async function withSource(config, run, requested = []) {
    const schema = identifier(config.schema ?? "main");
    const provider = await plugin(config.source);
    const instance = await DuckDBInstance.create(":memory:", {
        threads: "1",
        preserve_insertion_order: "true",
        memory_limit: "2048MiB",
    });
    try {
        const db = await instance.connect();
        try {
            const input = await provider.snapshot({
                db,
                schema,
                table: config.table,
                requested,
                outDir: config.outDir,
            });
            if (!input.version || !Object.hasOwn(input.tables, input.primary))
                throw Error("Missing source version or primary table " + input.primary);
            return await run({ db, schema, relation: input.tables[input.primary].relation, input });
        }
        finally {
            db.closeSync();
        }
    }
    finally {
        instance.closeSync();
    }
}
function configured(config) {
    const tables = tablesOf(config);
    return withSource(config, (ctx) => configuredOn(ctx, config), [
        ...Object.keys(tables),
        ...(config.documents ? [config.documents] : []),
    ]);
}
function tablesOf(config) {
    const { tables } = splitIndexes(config.indexes);
    return (config.planner?.plan ?? plan)(tables, config.auxiliary);
}
/** Build from an open source. relations gives each index its own already typed rows. */
export async function configuredOn({ db, schema, relation, input }, config, relations, report) {
    const { indexes, columns, destination, check, outDir } = config;
    if (!outDir?.trim() ||
        (!Object.keys(indexes).length && !Object.keys(config.auxiliary ?? {}).length))
        throw Error("missing output or indexes");
    if (check && !check.inputs?.length)
        throw Error("missing search inputs");
    const { tables: planned, assets } = splitIndexes(indexes);
    const tables = tablesOf(config);
    const available = new Set(Object.keys(input.tables));
    if (input.unnamed)
        for (const name of Object.keys(config.auxiliary ?? {}))
            available.add(name);
    const table = (name) => {
        if (!Object.hasOwn(input.tables, name))
            throw Error("Missing source table " + name);
        return input.tables[name].relation;
    };
    return await buildTables(db, tables, schema, outDir, input.version, input.createdAt ?? null, {
        destination,
        report,
        assets,
        logical: (config.planner?.schemas ?? readPlanner.schemas)(tables, contracts(planned, config.auxiliary)),
        available,
        format: config.format,
        sourceBytes: Object.keys(input.tables).length === 1 ? input.tables[input.primary].bytes : undefined,
        planner: config.planner?.write,
        overrides: config.tables,
        columns,
        async prepare(selected) {
            const rows = "sdb_source";
            if (!relations)
                await db.run(`create or replace temp table ${rows} as select * from ${relation}`);
            const checked = new Set();
            for (const [name, index] of Object.entries(indexes)) {
                if (index.logical && !checked.has(index.logical)) {
                    await verifySource(db, relations?.[name] ?? rows, relations ? name : (config.table ?? name), index.logical);
                    checked.add(index.logical);
                }
            }
            const extra = {};
            for (const [name, t] of Object.entries(config.auxiliary ?? {})) {
                if (!Object.hasOwn(selected, name))
                    continue;
                const primary = input.unnamed || name === input.primary;
                if (primary)
                    extra[name] = rows;
                const { logical } = t;
                if (logical && !(primary && checked.has(logical))) {
                    await verifySource(db, primary ? rows : table(name), name, logical);
                    if (primary)
                        checked.add(logical);
                }
            }
            let documents;
            if (config.documents) {
                const result = await db.runAndReadAll(`select count(*) from ${table(config.documents)}`);
                documents = Number(result.value(0, 0));
            }
            const prepared = await prepareIndexes(db, planned, rows, documents, input.unnamed ? undefined : input.primary);
            // Bind other snapshot relations by name for the planner. A search can
            // also use a secondary table without creating a new relation.
            for (const name of Object.keys(selected)) {
                if (Object.hasOwn(prepared, name) ||
                    Object.hasOwn(extra, name) ||
                    !Object.hasOwn(input.tables, name))
                    continue;
                const view = "__sdb_input_" + identifier(name);
                await db.run(`create or replace temp view "${view}" as select * from ${table(name)}`);
                extra[name] = view;
            }
            return { ...extra, ...prepared };
        },
        replay: check
            ? (dir, unlimited) => checkSearch(unlimited ? { ...check, reference: null } : check, dir, tables, {
                indexes,
                auxiliary: config.auxiliary,
                queries: config.queries,
                planner: config.planner,
            }, destination, columns, config.planner?.verify, unlimited)
            : undefined,
    });
}
// Replay configured queries against the existing output without resolving the source or writing.
export async function check(config) {
    const { check, outDir, indexes, auxiliary, destination, columns } = config;
    if (!check || !check.inputs?.length)
        throw Error("missing search inputs");
    if (!outDir?.trim())
        throw Error("missing output");
    await checkSearch(check, resolve(outDir, prefix(destination)), (config.planner?.plan ?? plan)(splitIndexes(indexes).tables, auxiliary), { indexes, auxiliary, queries: config.queries, planner: config.planner }, destination, columns, config.planner?.verify);
}

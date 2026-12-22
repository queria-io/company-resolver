import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withSource, configuredOn, check as checkBuilt } from "./build.js";
import { readGenerated, render, stageGenerated, textOptions } from "./generate.js";
import { resolveColumns } from "./infer.js";
import { table } from "./logical.js";
import { allRows, exact, fullText, parquet, prefix } from "./parquet.js";
import { prefix as prefixOf } from "./target.js";
const outputOf = (config) => resolve(config.output ?? "./src/sdb.generated.ts");
const word = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reserved = new Set(["then", "assets", "constructor", "__proto__", "prototype"]);
/** Config files that name columns by string. Declarations in code hold functions instead. */
export function isProject(config) {
    const groups = Object.values(config.indexes ?? {});
    return (groups.length > 0 &&
        groups.every((group) => !!group &&
            typeof group === "object" &&
            !Object.values(group).some((value) => typeof value === "function")));
}
function validate(config) {
    const files = new Map();
    for (const [name, group] of Object.entries(config.indexes)) {
        if (!Object.keys(group).length)
            throw Error("Declare a search for " + name);
        for (const id of [name, ...Object.keys(group)])
            if (!word.test(id) || reserved.has(id))
                throw Error(`Rename ${JSON.stringify(id)} in indexes. Use ASCII letters, digits and _.`);
        for (const id of Object.keys(group)) {
            const file = name + "_" + id;
            const label = `indexes.${name}.${id}`;
            if (files.has(file))
                throw Error(`${files.get(file)} and ${label} use the same file name. Rename one of them.`);
            files.set(file, label);
        }
    }
    for (const name of Object.keys(config.select ?? {}))
        if (!Object.hasOwn(config.indexes, name))
            throw Error("select names an unknown table " + name);
}
/** Row order within a file. Only the build uses it, so the generated code omits it. */
function ordered(index, order) {
    if (!order)
        return index;
    const tables = (name) => Object.fromEntries(Object.entries(index.tables(name)).map(([key, access]) => [
        key,
        access.by === "key" && access.distinct ? access : { ...access, order },
    ]));
    return { ...index, tables };
}
function indexOf(name, schema, id, setting) {
    const columns = table(schema);
    const label = `indexes.${name}.${id}`;
    const column = (key, kinds) => {
        if (!Object.hasOwn(schema, key))
            throw Error(`${label}: unknown column ${key}. Found: ${Object.keys(schema).join(", ")}`);
        if (!kinds.includes(schema[key].kind))
            throw Error(`${label}: ${key} is ${schema[key].kind}, expected ${kinds.join(" or ")}`);
        return columns[key];
    };
    const keys = ["text", "integer", "bigint"];
    if (setting.type === "exact")
        return exact(column(setting.column, keys), { order: setting.order });
    if (setting.type === "prefix") {
        const index = prefix(column(setting.column, ["text"]));
        return ordered(index, setting.order);
    }
    if (setting.type === "all")
        return allRows(columns, { order: setting.order });
    if (setting.type === "fullText") {
        const { columns: refs, values } = textOptions(setting);
        const options = {
            ...(refs.document ? { document: column(refs.document, keys) } : {}),
            ...(refs.filterBy ? { filterBy: column(refs.filterBy, ["text"]) } : {}),
        };
        const ref = column(setting.column, ["text"]);
        if (setting.match === undefined || setting.match === "contains")
            return ordered(fullText(ref, options), setting.order);
        if (values.match !== "partial")
            throw Error(label + ": match must be contains or partial");
        return ordered(fullText(ref, { ...options, ...values }), setting.order);
    }
    throw Error(label + ": unknown search " + JSON.stringify(setting));
}
function compile(config, schemas, relations, version) {
    const indexes = Object.fromEntries(Object.entries(config.indexes).map(([name, group]) => {
        const schema = schemas[name];
        if (!schema)
            throw Error(`Missing columns for ${name}. Run sdb build first.`);
        const declared = parquet(table(schema), Object.fromEntries(Object.entries(group).map(([id, setting]) => [id, indexOf(name, schema, id, setting)])), { namespace: name });
        // Each table feeds its own searches.
        const prepare = (key, ctx) => declared.prepare(key, { ...ctx, rows: relations[name], primaryTable: undefined });
        return [name, { ...declared, prepare }];
    }));
    const { host = "workers-assets", path = "data", manifest = "manifest.json", } = config.target ?? {};
    const target = { host, path, manifest };
    const destination = {
        ...target,
        pin: host === "r2" ? { version } : { bundled: true },
    };
    const compiled = {
        indexes,
        destination,
        outDir: config.outDir ?? "./public",
        format: config.format,
        tables: config.tables,
        check: config.check,
    };
    // R2 readers follow the current version, so data updates need no redeploy.
    const client = { ...target, pin: host === "r2" ? { current: true } : { bundled: true } };
    return { compiled, client: client };
}
export async function buildProject(config, { update = false } = {}) {
    validate(config);
    const output = outputOf(config);
    const generated = await readGenerated(output).catch((error) => {
        if (update && String(error.message).startsWith("Cannot read"))
            return null;
        throw error;
    });
    const previous = update ? null : generated;
    const names = Object.keys(config.indexes);
    return withSource({
        source: config.source,
        schema: config.schema,
        table: names[0],
        outDir: config.outDir ?? "./public",
    }, async (ctx) => {
        const { db, input } = ctx;
        const schemas = Object.create(null);
        const relations = Object.create(null);
        const tables = Object.create(null);
        const changes = [];
        for (const name of names) {
            if (!Object.hasOwn(input.tables, name))
                throw Error("Missing source table " + name);
            const source = input.tables[name];
            const relation = `"__sdb_rows_${name}"`;
            // Read remote rows once. Type checks and every search use this copy.
            await db.run(`create temp table ${relation} as select * from ${source.relation}`);
            const resolved = await resolveColumns(db, name, { ...source, relation }, previous?.[name], config.select?.[name]);
            for (const line of resolved.report)
                console.log(line);
            changes.push(...resolved.changes);
            schemas[name] = resolved.schema;
            relations[name] = "__sdb_typed_" + name;
            await db.run(`create temp view "${relations[name]}" as select * from ${resolved.relation}`);
            tables[name] = { ...source, relation: `"${relations[name]}"` };
        }
        if (changes.length)
            throw Error([
                "The source no longer matches " + output + ":",
                ...changes.map((c) => "  " + c),
                "Fix the source, or run sdb build --update to accept the change. The previous index is unchanged.",
            ].join("\n"));
        const { compiled, client } = compile(config, schemas, relations, input.version);
        const staged = await stageGenerated(output, render(config.indexes, schemas, client));
        const result = await configuredOn({
            ...ctx,
            relation: tables[names[0]].relation,
            input: { ...input, tables, unnamed: false },
        }, { ...compiled, source: config.source, table: names[0] }, relations, ({ fileBudget: { constrained, limit } }) => {
            const names = Object.keys(constrained);
            if (names.length)
                console.log(`warning: larger files for ${names.join(", ")} to stay within ${limit} files, so each search reads more`);
        }).catch(async (error) => {
            await staged.discard();
            throw error;
        });
        await staged.commit();
        return { ...result, output };
    }, names.slice(1));
}
export async function checkProject(config) {
    validate(config);
    const schemas = await readGenerated(outputOf(config));
    if (!schemas)
        throw Error("Run sdb build first");
    const first = compile(config, schemas, {}, "unknown").compiled;
    const directory = resolve(first.outDir, prefixOf(first.destination));
    const manifest = await readFile(join(directory, first.destination.manifest), "utf8");
    const { compiled } = compile(config, schemas, {}, JSON.parse(manifest).version);
    await checkBuilt({ ...compiled, source: config.source });
}

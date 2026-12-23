import { bucketTransform } from "./layout.js";
import { location } from "../target.js";
import { filteredTable, open } from "./reader.js";
export { hash } from "./layout.js";
function autoCount(name, resolve) {
    if (!resolve)
        throw Error("build or open the manifest before resolving " + name);
    return resolve(name);
}
export function layoutOf(tables, version, target, resolveCount) {
    return {
        sdb: 1,
        ...(Object.values(tables).some((t) => t.filterBy)
            ? {
                filtered: Object.fromEntries(Object.entries(tables)
                    .filter(([, t]) => t.filterBy)
                    .map(([n]) => [n, {}])),
            }
            : {}),
        version,
        tables: Object.fromEntries(Object.entries(tables).map(([name, { order: _order, optional: _optional, batchSize: _batch, secondary: _secondary, unfiltered: _unfiltered, ...t },]) => {
            const path = location(target, name);
            if (t.kind === "plain" || t.kind === "sorted")
                return [name, { ...t, path }];
            const buckets = t.buckets === "auto" ? autoCount(name, resolveCount) : t.buckets;
            const hash = bucketTransform(buckets);
            return [name, { ...t, buckets, path, hash }];
        })),
    };
}
export function verifyLayout(tables, actual, target, expectedColumns) {
    open(actual, target);
    return compareLayout(tables, actual, target, expectedColumns);
}
export function compareLayout(tables, actual, target, expectedColumns) {
    const expected = layoutOf(tables, actual.version, target, (name) => {
        const table = actual.tables[name];
        if (!table && tables[name].optional)
            return 1;
        if (table?.kind !== "hash" && table?.kind !== "filtered")
            throw Error("incompatible index " + name);
        return table.buckets;
    });
    for (const [name, table] of Object.entries(expected.tables)) {
        const found = actual.tables[name];
        if (!found && tables[name].optional)
            continue;
        if (expectedColumns &&
            (!expectedColumns[name] ||
                JSON.stringify(expectedColumns[name]) !== JSON.stringify(actual.columns?.[name])))
            throw Error("incompatible columns " + name);
        if (!found || Object.entries(table).some(([k, v]) => Reflect.get(found, k) !== v))
            throw Error("incompatible index " + name);
    }
    return actual.version;
}
export { open };
export function physical(a) {
    if (a.by === "all")
        return { kind: "plain", order: a.order };
    if (a.by === "prefix")
        return { kind: "sorted", key: a.key, order: a.order };
    const { key, rows, filterBy, unfiltered, blankValues } = a;
    const batchSize = filterBy ? 1 : a.keysPerQuery;
    const hints = {
        ...(batchSize ? { batchSize } : {}),
        ...(filterBy ? { filterBy, unfiltered, ...(blankValues ? { blankValues } : {}) } : {}),
    };
    const order = a.stable ? [...a.order, "row_number() over ()"] : a.order;
    if (rows !== undefined)
        return { kind: "hash", key, order, ...hints, buckets: buckets(a.distinct ? rows / 8 : rows) };
    return { kind: "hash", key, order, buckets: "auto", ...hints };
}
export function automatic(tables) {
    return Object.values(tables).some((t) => t.kind === "sorted" || ("buckets" in t && t.buckets === "auto"));
}
export function plan(indexes, other = {}) {
    const tables = Object.fromEntries(Object.entries(other).map(([k, { logical, ...t }]) => [k, t]));
    for (const [key, index] of Object.entries(indexes))
        for (const [name, table] of Object.entries(index.tables(key))) {
            if (Object.hasOwn(tables, name))
                throw Error("duplicate table " + name);
            const t = physical(table);
            tables[name] = t;
            if (t.filterBy) {
                const sub = filteredTable(name);
                if (Object.hasOwn(tables, sub))
                    throw Error("duplicate table " + sub);
                tables[sub] = {
                    kind: "filtered",
                    column: t.filterBy,
                    group: "__sdb_group",
                    nullBucket: true,
                    ...(t.blankValues ? { blankValues: true } : {}),
                    buckets: "auto",
                    order: t.order,
                };
            }
        }
    return tables;
}
export function buckets(rows) {
    if (!Number.isFinite(rows) || rows < 0)
        throw Error("invalid row estimate");
    return 2 ** Math.ceil(Math.log2(Math.max(1, rows / 1024)));
}
// Physical partitions of a logical table must decode to the same row type.
export function schemas(tables, logical) {
    const result = { ...logical };
    for (const [name, table] of Object.entries(tables)) {
        if (table.filterBy && logical[name])
            result[filteredTable(name)] = logical[name];
    }
    return result;
}
// Shared by build and read configurations. No writer import at runtime.
export const readPlanner = { plan, schemas, verify: verifyLayout, open };

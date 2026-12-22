import { decodeRows } from "./values.js";
import { directory, matches, validate } from "./directory.js";
import { location, targetPlugin } from "../target.js";
import { bucketTransform, hash, size, identifier } from "./layout.js";
export const filteredTable = (name) => name.endsWith("_rare") ? name.slice(0, -5) + "_hot" : name + "_hot";
export function open(layout, target, range, load) {
    return openWith({ sorted: sortedReader, filtered: filteredReader }, layout, target, range, load);
}
export function openWith(features, layout, target, range, load) {
    if (layout.sdb !== (layout.logical ? 4 : layout.large ? 3 : 1) ||
        (layout.logical
            ? !["parquet", "json"].includes(layout.format ?? "")
            : layout.format !== undefined) ||
        (layout.format === "json" && layout.ranges) ||
        !layout.version ||
        ("version" in target.pin && target.pin.version !== layout.version) ||
        (!Object.keys(layout.tables).length && !Object.keys(layout.assets ?? {}).length))
        throw Error("invalid index version or layout");
    if (layout.ranges && !targetPlugin(target.host).range)
        throw Error("target does not support range reads");
    const suffix = layout.format === "json" ? ".json" : ".parquet";
    const tables = new Map(Object.entries(layout.tables).map(([name, t]) => {
        if (t.path !== location(target, name))
            throw Error("invalid path");
        if (t.kind === "hash") {
            identifier(t.key);
            size(t.buckets);
            if (t.hash !== bucketTransform(t.buckets))
                throw Error("unknown hash");
        }
        else if (t.kind === "sorted") {
            identifier(t.key);
        }
        else if (t.kind === "filtered") {
            identifier(t.group);
            identifier(t.column);
            size(t.buckets);
            if (t.hash !== bucketTransform(t.buckets))
                throw Error("unknown filtered hash");
        }
        else if (t.kind !== "plain")
            throw Error("unknown partition");
        return [name, { ...t }];
    }));
    for (const name of Object.keys(layout.filtered ?? {})) {
        if (!tables.get(name)?.filterBy)
            throw Error("unknown filter table " + name);
    }
    for (const [name, t] of tables) {
        if (!t.filterBy)
            continue;
        identifier(t.filterBy);
        const sub = tables.get(filteredTable(name));
        const routes = layout.filtered?.[name];
        if (t.kind !== "hash" || sub?.kind !== "filtered" || sub.column !== t.filterBy || !routes)
            throw Error("invalid filter layout " + name);
        const groups = Object.values(routes);
        if (new Set(groups).size !== groups.length ||
            groups.some((n) => !Number.isSafeInteger(n) || n < 1) ||
            Object.keys(routes).some((key) => Object.hasOwn(layout.large?.[name] ?? {}, key)))
            throw Error("invalid filter group");
    }
    for (const [name, parts] of Object.entries(layout.large ?? {})) {
        const t = tables.get(name);
        if (t?.kind !== "hash" || layout.ranges?.[name])
            throw Error("invalid dedicated table");
        const ids = Object.values(parts);
        if (new Set(ids).size !== ids.length ||
            ids.some((i) => !Number.isSafeInteger(i) || i < t.buckets))
            throw Error("invalid dedicated partition");
    }
    const filtered = features.filtered?.(tables, suffix);
    const sorted = features.sorted?.(tables, suffix, layout, target, range, load);
    function unavailable() {
        throw Error("undeclared table operation");
    }
    function acceptFilter(row, column, values) {
        const value = row[column];
        return value != null && values.has(String(value));
    }
    async function getMany(read, name, keys, filters) {
        const t = tables.get(name);
        if (t?.kind !== "hash")
            throw Error("expected hash table " + name);
        const kind = layout.logical?.[name]?.[t.key]?.kind;
        const numeric = kind === "integer" || kind === "bigint";
        const wanted = new Set(keys);
        const paths = new Map();
        const selected = [];
        for (const key of wanted) {
            const groupId = layout.filtered?.[name]?.[key];
            if (typeof groupId === "number") {
                if (!filtered)
                    unavailable();
                selected.push(...filtered.groups(read, filteredTable(name), groupId, filters));
                continue;
            }
            const file = layout.large?.[name]?.[key];
            const bucket = typeof file === "number" ? file : hash(numeric ? BigInt(key) : key, t.buckets);
            const path = t.path + "/" + bucket + suffix;
            const group = paths.get(path);
            if (group)
                group.push(key);
            else
                paths.set(path, [key]);
        }
        const ranges = layout.ranges?.[name];
        const rows = await Promise.all([
            ...selected,
            ...[...paths].map(async ([path, group]) => {
                if (!ranges)
                    return read(path);
                const index = ranges[path];
                if (!index)
                    return [];
                const fetchRange = read.range ?? range;
                if (!fetchRange)
                    throw Error("missing range reader for " + name);
                const { readGroups } = await import("./ranges.js");
                return decodeRows(await readGroups(index, group, path, fetchRange, layout.columns?.[name], numeric), layout.logical?.[name], name);
            }),
        ]);
        return rows.flat().filter((row) => {
            const v = row[t.key];
            if (numeric ? typeof v !== "number" && typeof v !== "bigint" : typeof v !== "string")
                throw Error("missing key " + t.key);
            return (wanted.has(String(v)) && (!filters || !t.filterBy || acceptFilter(row, t.filterBy, filters)));
        });
    }
    return {
        startsWith: sorted?.startsWith ?? unavailable,
        all(read, name) {
            const t = tables.get(name);
            if (!t)
                return Promise.resolve([]);
            if (t.kind !== "plain")
                throw Error("expected plain table " + name);
            return read(t.path + suffix);
        },
        getMany,
        get(read, name, key, filters) {
            return getMany(read, name, [key], filters);
        },
        groups: filtered?.groups ?? unavailable,
        group: filtered?.group ?? unavailable,
        bucket: filtered?.bucket ?? unavailable,
        filterValue: filtered?.filterValue ?? unavailable,
    };
}
export function sortedReader(tables, suffix, layout, target, range, load) {
    const indexes = new Map();
    for (const [name, t] of tables)
        if (t.kind === "sorted") {
            identifier(t.key);
            const info = layout.directories?.[name];
            if (info)
                indexes.set(name, directory(info, target, name, layout.allocation?.[name], layout.version, load));
            else
                validate(layout.bounds?.[name], layout.allocation?.[name]);
        }
    return {
        async startsWith(read, name, prefix) {
            const t = tables.get(name);
            if (t?.kind !== "sorted")
                throw Error("expected sorted table " + name);
            if (!prefix)
                return [];
            const lookup = indexes.get(name);
            const ids = lookup
                ? await lookup(read.range ?? range, prefix)
                : layout.bounds[name].flatMap((b, i) => (matches(b, prefix) ? [i] : []));
            const files = ids.map((i) => read(t.path + "/" + i + suffix));
            return (await Promise.all(files)).flat().filter((row) => {
                const value = row[t.key];
                if (typeof value !== "string")
                    throw Error("missing prefix key " + t.key);
                return value.startsWith(prefix);
            });
        },
    };
}
export function filteredReader(tables, suffix) {
    function filteredPart(name) {
        const t = tables.get(name);
        if (t?.kind !== "filtered")
            throw Error("expected filtered table " + name);
        return t;
    }
    function partition(code, t) {
        if (typeof code !== "string" || (!t.blankValues && !code.trim()))
            throw Error("empty filter value");
        return hash(code, t.buckets);
    }
    function groups(read, name, group, codes) {
        const t = filteredPart(name);
        const ids = codes
            ? new Set([...codes].map((c) => partition(c, t)))
            : Array.from({ length: t.buckets + Number(!!t.nullBucket) }, (_, i) => i);
        return Array.from(ids, (i) => groupFile(read, name, group, i));
    }
    function groupFile(read, name, group, bucket) {
        const t = filteredPart(name);
        if (!Number.isSafeInteger(group) ||
            group < 0 ||
            !Number.isSafeInteger(bucket) ||
            bucket < 0 ||
            bucket >= t.buckets + Number(!!t.nullBucket))
            throw Error("invalid partition");
        return read(t.path + "/" + group + "/" + bucket + suffix);
    }
    return {
        groups,
        group: groupFile,
        bucket(name, code) {
            const t = filteredPart(name);
            return partition(code, t);
        },
        async filterValue(read, name, group, code) {
            const t = filteredPart(name);
            if (!Number.isSafeInteger(group) || group < 0)
                throw Error("invalid group");
            return read(t.path + "/" + group + "/" + partition(code, t) + suffix);
        },
    };
}

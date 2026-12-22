import { preloadDirectory } from "./planner/transport.js";
import { sortedReader } from "./planner/reader.js";
import { columnName, schemaKey, } from "./logical.js";
export function all(column, options = {}) {
    if (typeof column !== "string")
        return {
            kind: "plain",
            logical: column[schemaKey],
            ...options,
            order: options.order?.map((c) => '"' + columnName(column[schemaKey], c) + '"') ?? [],
        };
    return { kind: "plain", ...options, order: [column] };
}
/** Point reads from an already materialized catalog relation. */
export function lookup(key, options) {
    return {
        kind: "hash",
        key,
        buckets: "auto",
        secondary: true,
        order: options.order,
    };
}
export function prefix(input, arg, options) {
    if (typeof input === "string")
        return sorted(input, arg, options);
    const order = typeof arg === "object" ? arg.order?.map((c) => '"' + columnName(input.logical, c) + '"') : [];
    return { ...sorted(undefined, input.name, { order: order ?? [] }), logical: input.logical };
}
function sorted(table, column, options) {
    return {
        features: { sorted: sortedReader, preloadDirectory },
        // A file input or the primary catalog table is already materialized.
        prepare: (name, { rows, primaryTable }) => table && primaryTable && table !== primaryTable ? {} : { [table ?? name]: rows },
        tables(name) {
            return { [table ?? name]: { by: "prefix", key: column, order: options.order } };
        },
        bind(db, name, read) {
            return (query) => db.startsWith(read, table ?? name, query);
        },
    };
}

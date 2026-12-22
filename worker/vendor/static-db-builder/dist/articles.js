import { columnName, schemaKey } from "./logical.js";
export function description(table, options) {
    const schema = table[schemaKey];
    const name = (column) => {
        const key = columnName(schema, column);
        if (schema[key].kind !== "text" || schema[key].nullable)
            throw Error("Article columns require non-null text: " + key);
        return key;
    };
    const fields = options.fields.map(name);
    const filterBy = (options.filterBy ?? []).map(name);
    const select = options.select.map(name);
    if (!fields.length || !select.length || !options.language)
        throw Error("Missing article fields, select or language");
    return { fields, filterBy, select, language: options.language };
}
export function request(names, { limit = Number.MAX_SAFE_INTEGER, where } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 0)
        throw Error("Invalid limit");
    const filters = Object.entries(where ?? {});
    for (const [name, value] of filters) {
        if (!names.includes(name) || typeof value !== "string" || !value.trim())
            throw Error("Invalid filter " + name);
    }
    return { limit, filters };
}
export function project(row, columns) {
    return Object.fromEntries(columns.map((key) => [key, row[key]]));
}
export function loadRows({ files }) {
    let pending;
    return () => (pending ??= files("rows.json")
        .then((bytes) => {
        if (!bytes)
            throw Error("Missing rows.json");
        return JSON.parse(new TextDecoder().decode(bytes));
    })
        .catch((error) => {
        pending = undefined;
        throw error;
    }));
}

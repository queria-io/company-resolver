import { identifier } from "./planner/layout.js";
export const integer = () => ({ kind: "integer", nullable: false });
export const text = () => ({ kind: "text", nullable: false });
export const bigint = () => ({ kind: "bigint", nullable: false });
export const boolean = () => ({ kind: "boolean", nullable: false });
export const real = () => ({ kind: "real", nullable: false });
export const date = () => ({ kind: "date", nullable: false });
export const timestamp = () => ({ kind: "timestamp", nullable: false });
export const list = (element) => ({ kind: "list", element, nullable: false });
export const nullable = (column) => ({ ...column, nullable: true });
export const schemaKey = Symbol("SDB schema");
export function table(logical) {
    if (!Object.keys(logical).length)
        throw Error("Declare at least one table column");
    const refs = Object.entries(logical).map(([name, column]) => [
        identifier(name),
        { name, logical, kind: column.kind },
    ]);
    return Object.assign(Object.fromEntries(refs), { [schemaKey]: logical });
}
export function columnName(schema, column) {
    if (column.logical !== schema)
        throw Error("Column " + column.name + " belongs to a different table");
    return identifier(column.name);
}

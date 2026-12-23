export { csv, parquet } from "./sources/files.js";
export { fdl } from "./sources/fdl.js";
export { httpPublished } from "./queries.js";
/** Rows whose column equals the value. */
export const exact = (column, options = {}) => ({
    type: "exact",
    column,
    ...options,
});
/** Rows whose column starts with the text. */
export const prefix = (column, options = {}) => ({
    type: "prefix",
    column,
    ...options,
});
/** Rows whose column contains the text. */
export const fullText = (column, options = {}) => ({
    type: "fullText",
    column,
    ...options,
});
/** Every row, in one file. */
export const all = (options = {}) => ({ type: "all", ...options });

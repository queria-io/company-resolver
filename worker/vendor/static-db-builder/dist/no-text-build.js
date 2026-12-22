// Keep DuckDB preparation SQL out of browser and Worker bundles.
export function prepareText() {
    throw Error("Build full-text indexes in Node.js");
}

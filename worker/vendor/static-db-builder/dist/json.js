import { openAssets } from "./engine.js";
import { writeJson } from "#sdb-json-build";
import { description, loadRows, project, request, } from "./articles.js";
import { schemaKey } from "./logical.js";
const fold = (text) => text.normalize("NFKC").toLowerCase();
export function json(table, options) {
    const spec = description(table, options);
    return {
        openAssets,
        engine: "json",
        logical: table[schemaKey],
        contract: spec,
        capabilities: { match: "NFKC lower substring", score: false, filterBeforeK: true },
        write: (ctx) => writeJson(ctx, spec),
        bindAssets(ctx) {
            const read = loadRows(ctx);
            return {
                native: read,
                // Direct search needs no engine initialization.
                attach(_input) {
                    return () => { };
                },
                async search(q, opts) {
                    const { limit, filters } = request(spec.filterBy, opts);
                    const term = fold(q.trim());
                    const hits = [];
                    if (limit)
                        for (const row of await read()) {
                            if (filters.every(([k, v]) => row[k] === v) &&
                                spec.fields.some((k) => fold(row[k]).includes(term))) {
                                hits.push({ row: project(row, spec.select) });
                                if (hits.length === limit)
                                    break;
                            }
                        }
                    return hits;
                },
            };
        },
    };
}

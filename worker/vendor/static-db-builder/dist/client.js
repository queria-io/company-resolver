import { splitIndexes } from "./engine.js";
import { openTables } from "./parquet-client.js";
export { readPlanner } from "./planner/plan.js";
import { readPlanner } from "./planner/plan.js";
export { loadManifest } from "./planner/transport.js";
export async function createClient(config, io) {
    return bindClient(config, io);
}
/** Lower-level table declarations and custom reader tests, without engine groups. */
export async function createTableClient(config, io) {
    return bindClient({ ...config, planner: { ...readPlanner, ...config.planner } }, io, openTables);
}
async function bindClient(config, io, fallback) {
    const { tables, assets } = splitIndexes(config.indexes);
    const runtime = Object.values(tables).find((t) => t.openTables)?.openTables ?? fallback;
    const hasTables = Object.keys(tables).length || config.auxiliary || config.queries;
    if (!runtime && hasTables)
        throw Error("Declare table indexes with parquet(table, indexes)");
    const state = hasTables && runtime ? await runtime({ ...config, indexes: tables }, io) : undefined;
    const native = Object.values(assets)[0];
    if (native)
        return (await native.openAssets(assets, config.destination, io, state));
    if (!state)
        throw Error("missing indexes");
    return state.result;
}
/** Read index files over HTTP. Pass a binding's fetch to read Workers static assets. */
export function httpFiles(base = "/", fetcher = (url) => fetch(url)) {
    const root = String(base).replace(/\/?$/, "/");
    return async (path) => {
        const response = await fetcher(root + path);
        if (response.status === 404)
            return null;
        if (!response.ok)
            throw Error(response.status + " " + path);
        return response.arrayBuffer();
    };
}

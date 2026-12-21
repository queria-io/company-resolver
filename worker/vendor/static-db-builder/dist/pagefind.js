import { openAssets } from "./engine.js";
import { writePagefind } from "#sdb-pagefind-build";
import { description, request, } from "./articles.js";
import { schemaKey } from "./logical.js";
export function pagefind(table, options) {
    const spec = description(table, options);
    return {
        openAssets,
        engine: "pagefind",
        logical: table[schemaKey],
        contract: { ...spec, projection: "ranges-v1" },
        capabilities: { match: "language-specific words", score: false, filterBeforeK: true },
        settings: {
            required: spec,
            automatic: {
                projection: options.projection ?? "auto",
                basePath: "revision",
                init: "focus",
                preload: "preload",
            },
            tunable: { ranking: options.ranking ?? {} },
        },
        write: (ctx) => writePagefind(ctx, spec, options.projection),
        bindAssets(ctx) {
            const layout = ctx.layout;
            const single = layout?.mode === "single";
            const starts = single ? [0] : layout?.starts;
            if (!single &&
                (layout?.mode !== "grouped" ||
                    !Array.isArray(starts) ||
                    starts[0] !== 0 ||
                    starts.some((x, i) => !Number.isSafeInteger(x) || (i > 0 && x <= starts[i - 1]))))
                throw Error("Invalid Pagefind layout");
            const ranges = starts;
            const cache = new Map();
            function load(start) {
                const cached = cache.get(start);
                if (cached)
                    return cached;
                const path = single ? "rows.json" : "rows-" + start + ".json";
                const pending = ctx.files(path).then((bytes) => {
                    if (!bytes)
                        throw Error("Missing Pagefind rows " + path);
                    const rows = JSON.parse(new TextDecoder().decode(bytes));
                    if (!Array.isArray(rows))
                        throw Error("Invalid Pagefind rows " + path);
                    return rows;
                });
                cache.set(start, pending);
                pending.catch(() => cache.delete(start));
                return pending;
            }
            async function readRow(url) {
                if (typeof url !== "string" || !/^\/(0|[1-9]\d*)$/.test(url))
                    throw Error("Invalid Pagefind row reference");
                const id = Number(url.slice(1));
                let lo = 0, hi = ranges.length;
                while (lo + 1 < hi) {
                    const mid = Math.floor((lo + hi) / 2);
                    if (ranges[mid] <= id)
                        lo = mid;
                    else
                        hi = mid;
                }
                const start = ranges[lo];
                const row = (await load(start))[id - start];
                if (!row || spec.select.some((k) => typeof row[k] !== "string"))
                    throw Error("Invalid Pagefind row " + id);
                return row;
            }
            let pending;
            async function open() {
                if (!ctx.baseURL)
                    throw Error("Pagefind requires a browser and pinned baseURL");
                const module = await import(/* @vite-ignore */ ctx.baseURL + "pagefind.js");
                return module.createInstance({ basePath: ctx.baseURL, ranking: options.ranking });
            }
            const native = () => (pending ??= open().catch((error) => {
                pending = undefined;
                throw error;
            }));
            let ready;
            function warmup() {
                return (ready ??= Promise.all([
                    native().then((index) => index.init()),
                    single ? load(0) : undefined,
                ])
                    .then(() => { })
                    .catch((error) => {
                    ready = undefined;
                    throw error;
                }));
            }
            function attach(input) {
                const focus = () => {
                    // An optional speculative read must not reject an unrelated UI event.
                    void warmup().catch(() => { });
                };
                input.addEventListener("focus", focus);
                if (input.matches?.(":focus"))
                    focus();
                return () => input.removeEventListener("focus", focus);
            }
            async function search(q, opts) {
                const { limit, filters } = request(spec.filterBy, opts);
                if (!limit)
                    return [];
                // Join an in-flight warmup. On failure, try the normal search path.
                if (ready)
                    await ready.catch(() => { });
                const [{ results }] = await Promise.all([
                    native().then((index) => index.search(q, { filters: Object.fromEntries(filters) })),
                    single ? load(0) : undefined,
                ]);
                return Promise.all(results.slice(0, limit).map(async (hit) => ({
                    row: await readRow((await hit.data()).raw_url),
                })));
            }
            return {
                native,
                attach,
                search: Object.assign(search, {
                    warmup,
                    preload: async (q) => (await native()).preload(q),
                }),
            };
        },
    };
}

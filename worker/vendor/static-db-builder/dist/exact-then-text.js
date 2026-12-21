import { planFallbackConcurrency } from "./planner/concurrency.js";
/** Compose two named indexes. Only preparation can be speculative. */
export function exactThenText(indexes, options) {
    const { exact, text, prefetch = true } = options;
    const concurrency = planFallbackConcurrency(options.overrides?.concurrency);
    async function search(db, read, queries, resolve, stream = read) {
        const match = indexes[exact].bind(db, exact, read);
        const lookup = indexes[exact].lookup(db, exact, stream);
        const { prepare } = indexes[text].operations(db, text, read, stream);
        // Observe failures immediately, but surface them only for queries that need fallback.
        async function start(q) {
            try {
                return { prepared: await prepare(q) };
            }
            catch (error) {
                return { error };
            }
        }
        const exactResults = Promise.all(queries.map((q) => match(q)));
        const speculative = queries.map((q) => (typeof prefetch === "function" ? prefetch(q) : prefetch) ? start(q) : undefined);
        const matches = await exactResults;
        const answers = new Array(queries.length);
        const pending = [];
        queries.forEach((q, i) => {
            const answer = resolve.resolveExact(q, matches[i]);
            if (answer === null)
                pending.push(i);
            else
                answers[i] = answer;
        });
        let next = 0;
        async function run() {
            while (next < pending.length) {
                const i = pending[next++];
                const q = queries[i];
                const rows = matches[i];
                const [result, context] = await Promise.all([
                    (async () => {
                        const result = await (speculative[i] ?? start(q));
                        if ("error" in result)
                            throw result.error;
                        return result.prepared.execute(resolve.includeUnfiltered ?? false);
                    })(),
                    resolve.context?.(q, rows, (key) => lookup(q, key)),
                ]);
                answers[i] = resolve.resolveText(q, rows, result, context);
            }
        }
        await Promise.all(Array.from({ length: concurrency(pending.length) }, run));
        return answers;
    }
    return Object.assign(search, {
        client: (db, read, stream) => (queries, resolve) => search(db, read, queries, resolve, stream),
    });
}

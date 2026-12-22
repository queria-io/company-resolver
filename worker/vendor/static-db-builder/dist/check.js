import { setImmediate } from "node:timers";
// 検査専用。外部 I/O は全て read を経由し、run は開始した処理をすべて待つ。
export async function waves(run, load, range, trace) {
    const kept = new Map();
    let stages = 0;
    let reads = 0;
    // 同じ段の結果を全件揃えてから要求順に解放する。
    const pending = [];
    async function flush() {
        const stage = ++stages;
        trace?.push(pending.length);
        const release = await Promise.all(pending.splice(0).map((start) => start(stage)));
        for (const finish of release)
            finish();
    }
    function enqueue(task) {
        reads++;
        return new Promise((resolve, reject) => {
            if (!pending.length)
                setImmediate(flush);
            pending.push(async (stage) => {
                try {
                    const value = await task(stage);
                    return () => resolve(value);
                }
                catch (e) {
                    return () => reject(e);
                }
            });
        });
    }
    function reader(cache) {
        const read = (path) => {
            if (cache && kept.has(path))
                return kept.get(path);
            const result = enqueue((stage) => load(path, stage));
            if (cache)
                kept.set(path, result);
            return result;
        };
        if (!cache)
            read.uncached = true;
        if (range)
            read.range = (path, start, length) => enqueue(() => range(path, start, length));
        return read;
    }
    const answer = await run(reader(true), reader(false), enqueue);
    return { answer, stages, reads };
}
function validate(base, trial) {
    if (!base.length || base.length !== trial.length)
        throw Error("missing answers");
    for (const [i, b] of base.entries()) {
        const c = trial[i];
        if (!b.answer || c.answer !== b.answer)
            throw Error("answer " + i);
        const weight = b.weight ?? 1;
        if (!(weight > 0 && Number.isFinite(weight)) || (c.weight ?? weight) !== weight)
            throw Error("weight " + i);
        for (const r of [b, c]) {
            for (const key of ["stages", "reads", "bytes"])
                if (!Number.isSafeInteger(r[key]) || r[key] < 0)
                    throw Error(key + " " + i);
        }
    }
}
// Each replayed query counts once. The per-key byte cap is checked at build time.
export function checkExact(base, trial) {
    validate(base, trial);
    checkDistribution(base, trial, ["bytes", "reads", "stages"]);
}
function checkDistribution(base, trial, keys) {
    const rank = Math.ceil(0.95 * base.length) - 1;
    for (const key of keys) {
        const total = (rows) => rows.reduce((n, r) => n + BigInt(r[key]), 0n);
        const p95 = (rows) => rows.map((r) => r[key]).sort((a, b) => a - b)[rank];
        if (total(trial) > total(base))
            throw Error(key + " total");
        if (p95(trial) > p95(base))
            throw Error(key + " p95");
    }
}
export function check(base, trial, growth = 0.05) {
    if (!Number.isFinite(growth) || growth < 0)
        throw Error("invalid growth");
    validate(base, trial);
    for (const [i, b] of base.entries()) {
        if (trial[i].stages > b.stages)
            throw Error("stages " + i);
    }
    for (const key of ["reads", "bytes"]) {
        const total = (rows) => rows.reduce((sum, r, i) => sum + r[key] * (base[i].weight ?? 1), 0);
        const limit = total(base) * (1 + growth);
        if (!Number.isFinite(limit) || total(trial) > limit)
            throw Error(key + " budget");
    }
}
// Run the aggregate check and repeat it for individual sentinel queries.
// An increased request count can otherwise be hidden by the traffic mix.
export function checkReads(base, trial, sentinels = [], growth = 0.05) {
    check(base, trial, growth);
    for (const i of sentinels) {
        if (!Number.isSafeInteger(i) || i < 0 || i >= base.length)
            throw Error("unknown sentinel");
        try {
            check([base[i]], [trial[i]], growth);
        }
        catch (e) {
            throw Error("sentinel " + i + ": " + String(e));
        }
    }
    // Even low-frequency queries outside the selected sentinels must not fan out silently.
    for (const [i, before] of base.entries()) {
        if (trial[i].reads > 2 * before.reads)
            throw Error("reads spike " + i);
    }
}
// Only prefix layouts may trade extra parallel reads for a strict byte saving.
// Require measured fan-out, not just equal total depth or aggregate savings.
export function checkPrefix(base, trial) {
    validate(base, trial);
    for (const [i, after] of trial.entries()) {
        const before = base[i];
        if (after.stages > before.stages)
            throw Error("stages " + i);
        if (after.reads <= before.reads)
            continue;
        if (after.bytes >= before.bytes)
            throw Error("reads without byte saving " + i);
        for (const sample of [before, after]) {
            const widths = sample.byStage;
            if (!widths ||
                widths.length !== sample.stages ||
                widths.some((n) => !Number.isSafeInteger(n) || n < 1) ||
                widths.reduce((a, b) => a + b, 0) !== sample.reads)
                throw Error("missing stage evidence " + i);
        }
        const extra = after.byStage.reduce((sum, n, j) => sum + Math.max(0, n - before.byStage[j]), 0);
        if (extra < after.reads - before.reads)
            throw Error("reads not parallel " + i);
    }
    checkDistribution(base, trial, ["bytes", "stages"]);
}

import { directoryPath } from "./planner/directory.js";
import { automatic as autoLayout } from "./planner/plan.js";
import { targetPlugin } from "./target.js";
import { createHash } from "node:crypto";
import { readFile, open } from "node:fs/promises";
import { join } from "node:path";
import { checkPrefix, checkExact, checkReads, waves } from "./check.js";
import { verifyLayout } from "./search.js";
import { createTableClient as createClient } from "./client.js";
import { decodeFile, tableOf } from "./planner/transport.js";
function local(root, destination) {
    const locate = (path) => {
        const prefix = destination.path + "/";
        if (!path.startsWith(prefix) || path.split("/").includes("..") || path.includes("\\"))
            throw Error("invalid query path");
        return join(root, path.slice(prefix.length));
    };
    const files = async (path) => {
        try {
            return new Uint8Array(await readFile(locate(path))).buffer;
        }
        catch (error) {
            if (error.code === "ENOENT")
                return null;
            throw error;
        }
    };
    files.range = async (path, start, length) => {
        const file = await open(locate(path), "r");
        try {
            const data = new Uint8Array(length);
            const { bytesRead } = await file.read(data, 0, length, start);
            if (bytesRead !== length)
                throw Error("short local range");
            return data.buffer;
        }
        finally {
            await file.close();
        }
    };
    return files;
}
export async function published(reference, target) {
    if (reference === null)
        return null;
    if (typeof reference === "function") {
        const result = await reference();
        if (!result?.manifest)
            throw Error("missing published manifest");
        return result;
    }
    if (!reference?.trim())
        throw Error("missing reference directory");
    return {
        manifest: JSON.parse(await readFile(join(reference, target.manifest), "utf8")),
        read: local(reference, target),
    };
}
// Build declarations without bind cannot answer queries.
function clientConfig(client, destination) {
    const indexes = {};
    for (const [name, index] of Object.entries(client.indexes)) {
        if (!("bindAssets" in index) && (!("bind" in index) || typeof index.bind !== "function"))
            throw Error("check needs a searchable index: " + name);
        indexes[name] = index;
    }
    return { ...client, indexes, destination };
}
export async function checkSearch(check, directory, tables, client, destination, columns, verify = verifyLayout, measurementOnly = false) {
    const previous = await published(check.reference, destination);
    const candidate = JSON.parse(await readFile(join(directory, destination.manifest), "utf8"));
    verify(tables, candidate, destination, columns);
    if (previous) {
        const baseline = previous.manifest;
        if (typeof check.reference === "string" && candidate.version !== baseline.version)
            throw Error("reference version mismatch");
        if (typeof check.reference !== "string" ||
            baseline.sdb !== undefined ||
            baseline.tables ||
            baseline.columns)
            verify(tables, baseline, destination, columns ?? candidate.columns);
    }
    const lines = [];
    const sentinels = [];
    for (const file of check.inputs) {
        const text = (await readFile(file, "utf8")).trim();
        if (!text)
            throw Error("empty query group: " + file);
        sentinels.push(lines.length);
        for (const line of text.split("\n"))
            lines.push(line);
    }
    const hasPrefix = Object.values(tables).some((t) => t.kind === "sorted");
    async function measure(files, side) {
        const manifest = side === "candidate" ? candidate : previous.manifest;
        // Compare pinned builds. Bundled clients already have the imported manifest.
        // R2 replay begins after current.json has been resolved (matching hints).
        const startup = new Map();
        const manifestPath = destination.path + "/" + destination.manifest;
        if (hasPrefix) {
            const paths = [
                manifestPath,
                ...Object.keys(manifest.directories ?? {}).map((name) => directoryPath(destination, name, 0)),
            ];
            await Promise.all(paths.map(async (path) => {
                const data = await files(path);
                if (!data)
                    throw Error("missing prefix metadata " + path);
                startup.set(path, data);
            }));
            if (JSON.stringify(JSON.parse(new TextDecoder().decode(startup.get(manifestPath)))) !==
                JSON.stringify(manifest))
                throw Error("changed prefix manifest");
        }
        // The local consistency read of a bundled manifest is not a network request.
        const initialReads = startup.size - Number(hasPrefix && targetPlugin(destination.host).delivery === "bundled");
        let bytes = 0;
        const counted = async (path) => {
            if (startup.has(path))
                return startup.get(path);
            const data = await files(path);
            bytes += data?.byteLength ?? 0;
            return data;
        };
        // prepare reads range-packed tables the same way answer does.
        counted.range = files.range;
        const config = clientConfig(client, destination);
        const prepared = (check.prepare
            ? await check.prepare((await createClient(config, { manifest, files: counted })))
            : undefined);
        const load = async (path) => {
            const file = await counted(path);
            return file ? decodeFile(manifest, tableOf(destination, path), file) : [];
        };
        const results = [];
        for (const line of lines) {
            const cold = results.length === 0 && hasPrefix;
            bytes = cold ? [...startup.values()].reduce((n, b) => n + b.byteLength, 0) : 0;
            const byStage = cold && initialReads ? [initialReads] : [];
            const { answer, stages, reads } = await waves(async (read, once, fetchAsset) => {
                if (hasPrefix)
                    for (const reader of [read, once]) {
                        const get = reader.range;
                        reader.range = (path, offset, length) => {
                            const data = startup.get(path);
                            if (data)
                                return Promise.resolve(data.slice(offset, offset + length));
                            if (!get)
                                throw Error("missing range reader " + path);
                            return get(path, offset, length);
                        };
                    }
                const db = await createClient(config, {
                    manifest,
                    read,
                    stream: once,
                    assets: (path) => fetchAsset(() => counted(path)),
                });
                return check.answer(db, JSON.parse(line), prepared);
            }, load, files.range
                ? async (path, start, length) => {
                    const result = await files.range(path, start, length);
                    bytes += result.byteLength;
                    return result;
                }
                : undefined, byStage);
            results.push({
                answer: createHash("sha256").update(JSON.stringify(answer)).digest("hex"),
                stages: stages + Number(cold && initialReads > 0),
                reads: reads + (cold ? initialReads : 0),
                byStage,
                bytes,
            });
        }
        return results;
    }
    const baseline = previous ? await measure(previous.read, "reference") : null;
    const result = await measure(local(directory, destination), "candidate");
    if (measurementOnly)
        return result;
    const automatic = autoLayout(tables);
    if (automatic) {
        if (baseline) {
            if (hasPrefix)
                checkPrefix(baseline, result);
            else
                checkExact(baseline, result);
            // Keep the per-sentinel fan-out guard for batch reads across filter values.
            if (Object.values(tables).some((t) => t.batchSize))
                checkReads(baseline, result, sentinels, check.maxGrowth);
        }
    }
    else {
        const budget = destination.limits?.maxReadBytes;
        if (budget !== undefined && result.some((q) => q.bytes > budget))
            throw Error("query byte budget");
        if (baseline)
            checkReads(baseline, result, sentinels, check.maxGrowth);
    }
    if (!baseline)
        console.log("Initial build: no previous answers to compare");
    console.log("SDB search checked", lines.length);
    return result;
}
// A missing shard is distinct from a missing release. Only an authenticated
// 204 carrying the pinned ETag means that the partition is empty.
export function httpPublished(base, token, destination, get = fetch) {
    return async () => {
        if (!token || base.protocol !== "https:" || !base.pathname.endsWith("/"))
            throw Error("missing HTTPS publication endpoint or token");
        const request = (path, tag, range) => {
            if (!path.startsWith(destination.path + "/") ||
                !/^[a-zA-Z0-9_./-]+$/.test(path) ||
                path.includes(".."))
                throw Error("invalid published path");
            return get(new URL(path, base), {
                headers: {
                    Authorization: "Bearer " + token,
                    ...(tag ? { "If-Match": tag } : {}),
                    ...(range ? { Range: range } : {}),
                },
                redirect: "error",
            });
        };
        const response = await request(destination.path + "/" + destination.manifest);
        const tag = response.headers.get("etag");
        if (response.status !== 200 || !tag || tag.startsWith("W/"))
            throw Error("published manifest unavailable: " + response.status);
        const manifest = (await response.json());
        const read = async (path) => {
            const r = await request(path, tag);
            if (r.headers.get("etag") !== tag || ![200, 204].includes(r.status))
                throw Error("published index unavailable or changed: " + r.status);
            return r.status === 204 ? null : r.arrayBuffer();
        };
        read.range = async (path, start, length) => {
            const end = start + length - 1;
            const r = await request(path, tag, `bytes=${start}-${end}`);
            if (r.status !== 206 ||
                r.headers.get("etag") !== tag ||
                r.headers.get("content-range")?.split("/")[0] !== `bytes ${start}-${end}`)
                throw Error("invalid published range");
            const data = await r.arrayBuffer();
            if (data.byteLength !== length)
                throw Error("short published range");
            return data;
        };
        return { manifest, read };
    };
}

import { decodeRows } from "./values.js";
import { directoryPath } from "./directory.js";
import { validateColumns } from "./schema.js";
import { decompress, parquetReadObjects, parquetMetadata, supportsParquet } from "#sdb-parquet";
import { currentKey, revisionRoot, prefix, targetPlugin, } from "../target.js";
const compressors = { ZSTD: (data) => decompress(data) };
export const tableOf = (destination, path) => path.slice(destination.path.length + 1).split(/[/.]/)[0];
/** Rows as stored, before the logical types are applied. */
export async function decodeFile(manifest, name, file) {
    if (manifest.format === "json") {
        const data = JSON.parse(new TextDecoder().decode(file));
        if (!Array.isArray(data))
            throw Error("invalid JSON rows " + name);
        return data;
    }
    const metadata = parquetMetadata(file);
    validateColumns(metadata.schema, manifest.columns?.[name], name);
    return (await parquetReadObjects({ file, metadata, compressors }));
}
export async function loadManifest(destination, files) {
    const data = await files(prefix(destination) + "/" + destination.manifest);
    if (!data)
        throw Error("missing index version");
    return JSON.parse(new TextDecoder().decode(data));
}
// Resolve current once. All subsequent reads, including Range, use the immutable build.
export async function resolveClient(target, io) {
    if ("current" in target.pin) {
        if (targetPlugin(target.host).delivery !== "versioned" || !("files" in io) || io.manifest)
            throw Error("current requires versioned files without a pinned manifest");
        const data = await io.files(currentKey);
        if (!data)
            throw Error("missing current.json");
        io.onRead?.(currentKey, data.byteLength);
        const { version, revision, prefixPreload } = JSON.parse(new TextDecoder().decode(data));
        if (typeof version !== "string" || !version)
            throw Error("invalid current.json");
        const base = revisionRoot(revision);
        const range = io.range;
        const pinned = {
            files: (path) => io.files(base + path),
            baseURL: io.baseURL && new URL(base, io.baseURL).href,
            range: range && ((path, offset, length) => range(base + path, offset, length)),
            onRead: io.onRead,
        };
        const hints = new Set(Array.isArray(prefixPreload) ? prefixPreload : []);
        return {
            destination: { ...target, pin: { version: version } },
            io: pinned,
            revision,
            hints,
        };
    }
    const destination = { ...target, pin: target.pin };
    if (targetPlugin(target.host).delivery === "bundled" && !io.manifest && "files" in io) {
        const manifest = await loadManifest(destination, io.files);
        return { destination, io: { ...io, manifest } };
    }
    return { destination, io };
}
export async function preloadDirectory(destination, io, sorted = []) {
    const prefetched = new Map();
    const fetchDirectory = "files" in io
        ? async (path) => {
            const data = await io.files(path);
            if (data)
                io.onRead?.(path, data.byteLength);
            return data;
        }
        : undefined;
    const [manifest, initial] = await Promise.all([
        io.manifest ?? ("files" in io ? loadManifest(destination, io.files) : undefined),
        Promise.all(sorted.map(async (name) => {
            if (!fetchDirectory || (io.manifest && !io.manifest.directories?.[name]))
                return;
            const path = directoryPath(destination, name, 0);
            try {
                return { name, path, data: await fetchDirectory(path) };
            }
            catch (error) {
                return { name, path, error };
            }
        })),
    ]);
    if (!manifest)
        throw Error("missing index version");
    for (const item of initial) {
        if (!item || !manifest.directories?.[item.name])
            continue;
        if ("error" in item)
            throw item.error;
        if (!item.data || item.data.byteLength !== manifest.directories[item.name].pages?.[0]?.bytes)
            throw Error("missing or short directory " + item.path);
        prefetched.set(item.path, item.data);
    }
    const directoryFiles = fetchDirectory
        ? async (path) => {
            const data = prefetched.get(path);
            if (!data)
                return fetchDirectory(path);
            prefetched.delete(path);
            return data;
        }
        : undefined;
    return { manifest, directoryFiles };
}
export async function connect(destination, io, sorted, names) {
    const { manifest, directoryFiles } = sorted
        ? await sorted(destination, io, names)
        : {
            manifest: "files" in io
                ? (io.manifest ?? (await loadManifest(destination, io.files)))
                : io.manifest,
            directoryFiles: undefined,
        };
    if (manifest.revision || manifest.columns) {
        for (const name of Object.keys(manifest.tables))
            if (!Array.isArray(manifest.columns?.[name]))
                throw Error("missing columns " + name);
    }
    if (!supportsParquet && manifest.format !== "json")
        throw Error("This reader supports JSON only. Remove the sdb-json condition to read Parquet.");
    let read, stream;
    if ("read" in io) {
        const typed = (fn) => {
            if (!manifest.logical)
                return fn;
            const wrap = async (path) => {
                const name = tableOf(destination, path);
                return decodeRows(await fn(path), manifest.logical?.[name], name);
            };
            wrap.range = fn.range;
            wrap.uncached = fn.uncached;
            return wrap;
        };
        read = typed(io.read);
        stream = io.stream ? typed(io.stream) : read;
    }
    else {
        const cache = new Map();
        const load = async (path) => {
            const file = await io.files(path);
            if (!file)
                return [];
            io.onRead?.(path, file.byteLength);
            const name = tableOf(destination, path);
            return decodeRows(await decodeFile(manifest, name, file), manifest.logical?.[name], name);
        };
        // Searches running together often need the same file. Share the read, not the memory.
        const active = new Map();
        stream = (path) => {
            let pending = active.get(path);
            if (!pending) {
                pending = load(path).finally(() => active.delete(path));
                active.set(path, pending);
            }
            return pending;
        };
        stream.uncached = true;
        read = (path) => {
            let pending = cache.get(path);
            if (!pending) {
                pending = stream(path);
                cache.set(path, pending);
                pending.catch(() => cache.delete(path));
            }
            return pending;
        };
    }
    const range = io.range && "files" in io && io.onRead
        ? async (path, offset, length) => {
            const bytes = await io.range(path, offset, length);
            io.onRead(path, bytes.byteLength);
            return bytes;
        }
        : io.range;
    return { manifest, read, stream, range, directoryFiles };
}

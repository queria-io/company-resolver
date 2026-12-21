import { identifier } from "./planner/layout.js";
import { assertReadable } from "./target.js";
import { resolveClient, loadManifest, } from "./planner/transport.js";
export function assetContract(index) {
    return { engine: index.engine, logical: index.logical, contract: index.contract };
}
export function splitIndexes(indexes) {
    const tables = Object.create(null);
    const assets = Object.create(null);
    for (const [name, index] of Object.entries(indexes)) {
        if ("bindAssets" in index)
            assets[name] = index;
        else
            tables[name] = index;
    }
    return { tables, assets };
}
/** Only native declarations import this path. Mixed builds share the resolved snapshot. */
export async function openAssets(assets, target, io, existing) {
    const state = existing ?? (await nativeOnly(target, io));
    const { manifest, pinned, destination, result } = state;
    for (const [name, index] of Object.entries(assets)) {
        if (Object.hasOwn(result, name) || name === "then")
            throw Error("duplicate or reserved client member " + name);
        if (JSON.stringify(manifest.assets?.[name]) !== JSON.stringify(assetContract(index)))
            throw Error("incompatible engine declaration " + name);
        const root = destination.path + "/assets/" + identifier(name) + "/";
        const files = "files" in pinned ? pinned.files : pinned.assets;
        if (!files)
            throw Error("missing asset transport");
        result[name] = index.bindAssets({
            layout: manifest.assetLayouts?.[name],
            baseURL: "baseURL" in pinned && pinned.baseURL ? new URL(root, pinned.baseURL).href : undefined,
            async files(relative) {
                if (!relative
                    .split("/")
                    .every((part) => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== "." && part !== ".."))
                    throw Error("invalid asset path");
                const data = await files(root + relative);
                if (data && "files" in pinned)
                    pinned.onRead?.(root + relative, data.byteLength);
                return data;
            },
        });
    }
    return result;
}
async function nativeOnly(target, io) {
    const { destination, io: pinned, revision } = await resolveClient(target, io);
    const manifest = "files" in pinned
        ? (pinned.manifest ?? (await loadManifest(destination, pinned.files)))
        : pinned.manifest;
    assertReadable(destination, manifest);
    if (!manifest.version ||
        ("version" in destination.pin && destination.pin.version !== manifest.version) ||
        (revision && revision !== manifest.revision))
        throw Error("invalid engine revision");
    return { destination, pinned, manifest, result: Object.create(null) };
}

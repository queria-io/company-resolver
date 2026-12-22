import { contracts, verifyContracts } from "./contracts.js";
import { assertReadable } from "./target.js";
import { connect, resolveClient } from "./planner/transport.js";
import { plan, schemas, compareLayout } from "./planner/plan.js";
import { openWith } from "./planner/reader.js";
export async function openTables(config, io) {
    const { indexes, auxiliary, queries } = config;
    const { destination, io: pinned, hints, revision } = await resolveClient(config.destination, io);
    const planner = { plan, schemas, verify: compareLayout, ...config.planner };
    const tables = planner.plan(indexes, auxiliary);
    const features = Object.assign({}, ...Object.values(indexes).map((index) => index.features));
    const { manifest, read, stream, range, directoryFiles } = await connect(destination, pinned, features.preloadDirectory, Object.keys(tables).filter((name) => tables[name].kind === "sorted" &&
        (pinned.manifest ? pinned.manifest.directories?.[name] : hints?.has(name))));
    assertReadable(destination, manifest);
    planner.verify(tables, manifest, destination);
    verifyContracts(planner.schemas(tables, contracts(indexes, auxiliary)), manifest);
    if (revision && manifest.revision !== revision)
        throw Error("current revision mismatch");
    if (hints) {
        const actual = Object.keys(manifest.directories ?? {});
        if (actual.length !== hints.size || actual.some((name) => !hints.has(name))) {
            console.warn("SDB: prefixPreload differs from manifest. Using manifest. Check current.json.");
        }
    }
    const reader = config.reader ?? planner.open;
    const db = reader
        ? reader(manifest, destination, range, directoryFiles)
        : openWith(features, manifest, destination, range, directoryFiles);
    const result = Object.create(null);
    for (const [name, index] of Object.entries(indexes)) {
        result[name] = index.bind(db, name, read, stream);
    }
    for (const [name, t] of Object.entries(auxiliary ?? {})) {
        if (Object.hasOwn(result, name))
            throw Error("duplicate client member " + name);
        result[name] =
            t.kind === "plain"
                ? { all: () => db.all(read, name) }
                : { get: (key) => db.get(read, name, key) };
    }
    for (const [name, run] of Object.entries(queries ?? {})) {
        if (Object.hasOwn(result, name))
            throw Error("duplicate client member " + name);
        result[name] = run.client(db, read, stream);
    }
    if (typeof result.then === "function")
        throw Error("reserved client name then");
    return { result, manifest, pinned, destination };
}

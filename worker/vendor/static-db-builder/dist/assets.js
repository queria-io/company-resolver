import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { identifier } from "./planner/layout.js";
import { assetContract } from "./engine.js";
export async function writeAssets(db, out, assets, manifest, limits) {
    const files = new Set();
    for (const [name, index] of Object.entries(assets)) {
        const root = "assets/" + identifier(name);
        const dir = join(out, root);
        await mkdir(dir, { recursive: true });
        const layout = await index.write({ db, rows: "sdb_source", out: dir, limits });
        if (layout)
            (manifest.assetLayouts ??= Object.create(null))[name] = layout;
        let count = 0;
        for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
            if (!/^[A-Za-z0-9_.-]+$/.test(entry.name) || (!entry.isFile() && !entry.isDirectory()))
                throw Error("invalid engine file " + entry.name);
            if (entry.isDirectory())
                continue;
            const path = join(entry.parentPath, entry.name).slice(out.length + 1);
            files.add(path);
            count++;
        }
        if (!count)
            throw Error("empty engine output " + name);
        (manifest.assets ??= Object.create(null))[name] = assetContract(index);
    }
    return files;
}

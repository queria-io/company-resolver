export function contracts(indexes, auxiliary = {}) {
    const schemas = Object.create(null);
    for (const [name, raw] of Object.entries(auxiliary)) {
        const { logical } = raw;
        if (logical)
            schemas[name] = logical;
    }
    for (const [name, raw] of Object.entries(indexes)) {
        const index = raw;
        if (!index.logical)
            continue;
        for (const [key, access] of Object.entries(index.tables(name))) {
            const schema = (access.by === "key" && access.logical) || index.logical;
            schemas[key] = schema;
        }
    }
    return schemas;
}
function same(a, b) {
    return (!!b &&
        a.kind === b.kind &&
        a.nullable === b.nullable &&
        (a.kind !== "list" || (b.kind === "list" && same(a.element, b.element))));
}
export function verifyContracts(expected, manifest) {
    for (const [name, columns] of Object.entries(expected)) {
        if (!Object.hasOwn(manifest.tables, name))
            continue; // optional auxiliary, already checked by verifyLayout
        const found = manifest.logical?.[name];
        if (!found || Object.keys(found).length !== Object.keys(columns).length)
            throw Error("incompatible logical schema for " + name + "; rebuild with the current declaration");
        for (const [key, col] of Object.entries(columns)) {
            if (!same(col, found[key]))
                throw Error("incompatible logical column " +
                    name +
                    "." +
                    key +
                    "; rebuild with the current declaration");
        }
    }
}

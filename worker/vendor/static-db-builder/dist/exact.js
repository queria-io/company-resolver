export function exact(key, o) {
    if (typeof key === "string")
        return keyed(key, o);
    return {
        ...keyed(key.name, { key: String, accept: () => true, order: o?.order }),
        logical: key.logical,
    };
}
function keyed(key, o) {
    return {
        prepare: (name, { rows }) => ({ [name]: rows }),
        tables: (name) => ({
            [name]: {
                by: "key",
                key,
                rows: o.rows,
                order: o.order ?? [],
                stable: true,
            },
        }),
        // Many different keys may be looked up on one client, so prefer the reader that keeps nothing.
        bind(db, name, read, stream = read) {
            const lookup = this.lookup(db, name, stream);
            return (q) => lookup(q, o.key(q));
        },
        lookup(db, name, read) {
            return async (q, value) => value ? (await db.get(read, name, value)).filter((r) => o.accept(q, r)) : [];
        },
    };
}

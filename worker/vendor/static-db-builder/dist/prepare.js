export async function prepareIndexes(db, indexes, rows, documents, primaryTable) {
    const prepared = {};
    const context = { db, rows, documents, primaryTable };
    for (const [name, index] of Object.entries(indexes))
        Object.assign(prepared, await index.prepare(name, context));
    return prepared;
}

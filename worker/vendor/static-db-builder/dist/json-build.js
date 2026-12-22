import { writeFile } from "node:fs/promises";
import { join } from "node:path";
export async function documents({ db, rows }, { fields, filterBy, select }) {
    const columns = [...new Set([...fields, ...filterBy, ...select])];
    const sql = columns.map((key) => '"' + key + '"').join(", ");
    const result = await db.runAndReadAll("select " + sql + " from " + rows);
    const data = result.getRowObjects();
    for (const row of data) {
        for (const name of columns)
            if (typeof row[name] !== "string")
                throw Error("Invalid text column " + name);
    }
    return data;
}
export async function writeRows(out, data) {
    await writeFile(join(out, "rows.json"), JSON.stringify(data));
}
export async function writeJson(ctx, spec) {
    await writeRows(ctx.out, await documents(ctx, spec));
}

import { join } from "node:path";
import "tsx/esm";
import { buildProject, describeSource } from "static-db-builder/build";
import { fdlSource } from "@queria-io/fdl-files/sdb";

const fdl = fdlSource(describeSource);

const { default: settings } = await import("../sdb.config.ts");
const { withCompanies } = await import("./company-source.ts");

/** 手元の DuckLake のカタログの、スキーマ forward の表 */
const local = (catalog, version) => ({
  async snapshot({ db, table, requested }) {
    await db.run(`ATTACH '${catalog.replaceAll("'", "''")}' AS c (READ_ONLY)`);
    const tables = {};
    for (const name of new Set([table, ...requested])) {
      const relation = `c.forward."${name}"`;
      tables[name] = { relation, schema: await describeSource(db, relation) };
    }
    return { version, primary: table, tables };
  },
});

const config = { ...settings };
const [arg, catalog, outDir] = process.argv.slice(2);

// --catalog builds an isolated local fixture. Never fall back to the public output.
if (arg === "--catalog") {
  if (!catalog || !outDir) throw Error("expected --catalog <input> <output>");
  config.source = withCompanies(local(catalog, "019a3c4e-0000-7000-8000-000000000000"));
  config.host = { ...config.host, directory: join(outDir, "data") };
  config.check = false;
} else if (arg) {
  config.source = withCompanies(
    fdl(arg, { version: process.env.SDB_FDL_VERSION, schema: "forward" }),
  );
}

const { count, bytes } = await buildProject(config);
console.log(`${count} files, ${(bytes / 2 ** 20).toFixed(0)} MiB`);

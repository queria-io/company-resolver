import "tsx/esm";
import { buildProject } from "static-db-builder/build";
import { fdl } from "static-db-builder/source/fdl";

const { default: settings } = await import("../sdb.config.ts");
const config = { ...settings };
const [arg, catalog, outDir] = process.argv.slice(2);

// --catalog builds an isolated local fixture. Never fall back to the public output.
if (arg === "--catalog") {
  if (!catalog || !outDir) throw Error("expected --catalog <input> <output>");
  config.source = { catalog, version: "019a3c4e-0000-7000-8000-000000000000" };
  config.outDir = outDir;
  config.check = false;
} else if (arg) {
  config.source = fdl(arg, { version: process.env.SDB_FDL_VERSION });
}

const { count, bytes } = await buildProject(config);
console.log(`${count} files, ${(bytes / 2 ** 20).toFixed(0)} MiB`);

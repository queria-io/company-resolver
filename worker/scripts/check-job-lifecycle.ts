import { readFileSync } from "node:fs";
import { checkLifecycle } from "./job-lifecycle";

try {
  checkLifecycle(JSON.parse(readFileSync(0, "utf8")));
  console.log(
    "OK: jobs/ deletion rule matches the configured age and no overlapping locks were found.",
  );
} catch {
  console.error(
    "Check lifecycle and lock JSON: expected one active deletion rule for jobs/ with the configured age and no overlapping deletion rules or locks.",
  );
  process.exitCode = 1;
}

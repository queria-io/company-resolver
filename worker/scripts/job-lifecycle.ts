import { z } from "zod";
import { RETENTION_DAYS } from "../src/retention";

const rule = z.object({
  enabled: z.boolean(),
  conditions: z.object({ prefix: z.string().optional() }).strict(),
  deleteObjectsTransition: z
    .object({
      condition: z.object({
        type: z.string(),
        maxAge: z.number().optional(),
      }),
    })
    .optional(),
});
const config = z.object({ rules: z.array(z.unknown()) }).strict();
const lock = z.object({
  enabled: z.boolean(),
  prefix: z.string().optional(),
  condition: z.object({ type: z.string() }),
});
const overlaps = (prefix = "") => "jobs/".startsWith(prefix) || prefix.startsWith("jobs/");
const response = z.union([
  z.object({ success: z.literal(true), result: config }).transform((v) => v.result),
  config,
  z.array(z.unknown()).transform((rules) => ({ rules })),
]);

export function checkLifecycle(input: unknown) {
  const [lifecycle, locks] = z.tuple([response, response]).parse(input);
  if (
    z
      .array(lock)
      .parse(locks.rules)
      .some((item) => item.enabled && overlaps(item.prefix))
  )
    throw new Error();
  const rules = z.array(rule).parse(lifecycle.rules);
  const matches = rules.filter(({ enabled, conditions, deleteObjectsTransition }) => {
    return enabled && deleteObjectsTransition && overlaps(conditions.prefix);
  });
  const condition = matches[0]?.deleteObjectsTransition?.condition;
  if (
    matches.length !== 1 ||
    matches[0].conditions.prefix !== "jobs/" ||
    condition?.type !== "Age" ||
    condition.maxAge !== RETENTION_DAYS * 86400
  ) {
    throw new Error();
  }
}

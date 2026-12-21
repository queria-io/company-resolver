import type { LogicalSchema } from "./logical.js";
import type { Layout } from "./planner/reader.js";
export declare function contracts(indexes: Record<string, unknown>, auxiliary?: Record<string, unknown>): Record<string, LogicalSchema>;
export declare function verifyContracts(expected: Record<string, LogicalSchema>, manifest: Layout): void;

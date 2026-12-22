import type { LogicalSchema } from "../logical.js";
export declare function decodeRows<T>(rows: T[], schema: LogicalSchema | undefined, table: string): T[];

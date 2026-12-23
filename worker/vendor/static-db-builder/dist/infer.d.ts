import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalSchema } from "./logical.js";
import type { SourceTable } from "./sources/source.js";
export type Resolved = {
    schema: LogicalSchema;
    relation: string;
    report: string[];
    /** Differences from the previous types that need the owner's decision. */
    changes: string[];
};
/** Decide column types, keeping the previously generated ones while the data still fits. */
export declare function resolveColumns(db: DuckDBConnection, table: string, source: SourceTable, previous: LogicalSchema | undefined, select: readonly string[] | undefined): Promise<Resolved>;

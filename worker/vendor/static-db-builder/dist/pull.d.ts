import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalColumn, LogicalSchema } from "./logical.js";
export declare function describe(db: DuckDBConnection, relation: string): Promise<{
    name: string;
    type: string;
    field: LogicalColumn | undefined;
}[]>;
export declare function writeDeclaration(db: DuckDBConnection, relation: string): Promise<void>;
export declare function verifySource(db: DuckDBConnection, relation: string, name: string, fields: LogicalSchema): Promise<void>;

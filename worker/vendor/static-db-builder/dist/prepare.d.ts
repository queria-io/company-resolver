import type { DuckDBConnection } from "@duckdb/node-api";
import type { Index } from "./access.js";
export type PrepareContext = {
    db: DuckDBConnection;
    rows: string;
    documents?: number;
    primaryTable?: string;
};
type Relations = Record<string, string>;
export type BuildIndex = Index & {
    prepare(name: string, context: PrepareContext): Relations | Promise<Relations>;
};
export declare function prepareIndexes(db: DuckDBConnection, indexes: Record<string, BuildIndex>, rows: string, documents?: number, primaryTable?: string): Promise<Record<string, string>>;
export {};

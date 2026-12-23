import type { DuckDBConnection } from "@duckdb/node-api";
import { describe } from "../source-schema.js";
type Version = {
    version: string;
    createdAt?: string | null;
};
export type Catalog = Version & {
    catalog: string;
};
export type Files = Version & {
    files: readonly string[];
};
export type SourceTable = {
    /** Trusted DuckDB relation with deletes and column mapping already applied. */
    relation: string;
    schema: Awaited<ReturnType<typeof describe>>;
    /** Columns read as raw text, whose type is still to be decided. */
    untyped?: readonly string[];
    reusableFiles?: readonly {
        path: string;
        hash: string;
        bytes: number;
    }[];
    bytes?: number;
};
export type SourceSnapshot = Version & {
    primary: string;
    tables: Record<string, SourceTable>;
    /** Unnamed single inputs also feed plain auxiliary views of the same rows. */
    unnamed?: boolean;
};
export type SourcePlugin = {
    snapshot(context: {
        db: DuckDBConnection;
        schema: string;
        table?: string;
        requested: readonly string[];
        outDir?: string;
    }): Promise<SourceSnapshot>;
};
type Provider<T> = T | (() => Promise<T>);
export type SourceConfig = {
    source: SourcePlugin;
    schema?: string;
    table?: string;
    documents?: string;
} | {
    source: Provider<Catalog>;
    schema: string;
    table: string;
    documents?: string;
} | {
    source: Provider<Files>;
    schema?: never;
    table?: never;
    documents?: never;
};
export type Source = SourceConfig["source"];
export declare function catalogSource(input: Catalog): SourcePlugin;
export declare function plugin(source: Source): Promise<SourcePlugin>;
export {};

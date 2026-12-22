import { type DuckDBConnection } from "@duckdb/node-api";
import { type AssetEngine } from "./engine.js";
import type { LogicalSchema } from "./logical.js";
import { build as buildTables } from "./tables.js";
import { plan, type Tables, type Target, type Planner } from "./planner/plan.js";
import { type BuildIndex } from "./prepare.js";
import { defaultPlanner as write, type WritePlanner } from "./planner/write.js";
export declare const defaultPlanner: {
    write: typeof write;
    plan: typeof plan;
    schemas: typeof import("./planner/plan.js").schemas;
    verify: typeof import("./planner/plan.js").verifyLayout;
    open: typeof import("./planner/reader.js").open;
};
export type { WritePlanner };
export { buildProject } from "./project.js";
export type { Config } from "./config.js";
export type { BuildIndex, PrepareContext } from "./prepare.js";
import { type SearchCheck, type Published } from "./queries.js";
import { createClient } from "./client.js";
export type { SearchCheck, Published };
export { httpPublished } from "./queries.js";
import { type SourceConfig as InputConfig, type SourceSnapshot } from "./sources/source.js";
export { describe as describeSource } from "./source-schema.js";
export { fdl } from "./sources/fdl.js";
export { csv, parquet } from "./sources/files.js";
export type { Source, SourcePlugin, SourceSnapshot, SourceTable } from "./sources/source.js";
type Columns = Record<string, readonly (readonly string[])[]>;
export type BuildConfig<Q> = {
    indexes: Record<string, (BuildIndex & {
        logical?: LogicalSchema;
    }) | AssetEngine>;
    format?: "json" | "parquet";
    tables?: import("./planner/write.js").Overrides;
    planner?: Planner & {
        write?: WritePlanner;
    };
    destination: Target;
    outDir: string;
    /** Combined searches for the client, such as exactThenText. Used by check. */
    queries?: Parameters<typeof createClient>[0]["queries"];
    check?: SearchCheck<Q, any, any> | false;
    auxiliary?: Tables;
    columns?: Columns;
} & InputConfig;
export declare function build<Q>(...args: [BuildConfig<Q>] | Parameters<typeof buildTables>): Promise<{
    target: {
        range: boolean;
        latencyMs: number | null;
        maxFiles: number;
        maxFile: number;
        maxReadBytes: number;
    };
    assetLayouts: Record<string, Record<string, unknown>> | undefined;
    fileBudget: {
        queries: number;
        increasedQueries: number | null;
        limit: number;
        used: number;
        manifest: number;
        directories: number;
        allocation: Record<string, number> | undefined;
        constrained: Record<string, {
            requested: number;
            planned: number;
        }>;
        directoryCosts: Record<string, {
            baseline?: {
                latencyMs: number;
                bytesPerSecond: number;
                stageBytes: number;
                reason: string;
                pages: number;
            } | undefined;
            inlineBytes: number;
            externalBytes: number;
            wholeBytes: number;
            splitBytes: number;
            indexBytes: number;
            candidatePages: number;
            chosen: {
                latencyMs: number;
                bytesPerSecond: number;
                stageBytes: number;
                reason: string;
                pages: number;
            };
        }>;
        bucketOverrides: Record<string, {
            defaultBuckets: number;
            buckets: number;
        }>;
    };
    passes: {
        seconds: number;
        verifySeconds: number;
        maxRSSKiB: number;
        bytes: number;
        files: number;
        maxFile: number;
        maxSkew: number;
        parts: Record<string, {
            bytes: number;
            files: number;
            maxFile: number;
            skew: number;
        }>;
    }[];
    differentFiles: number | null;
    checked: Record<string, number>;
    publish?: ((put: (key: string, data: Uint8Array) => Promise<unknown>) => Promise<void>) | undefined;
    count: number;
    bytes: number;
}>;
type SourceConfig = Pick<BuildConfig<unknown>, "source" | "table" | "schema"> & {
    outDir?: string;
};
type Context = {
    db: DuckDBConnection;
    schema: string;
    relation: string;
    input: SourceSnapshot;
};
export declare function withSource<T>(config: SourceConfig, run: (ctx: Context) => Promise<T>, requested?: readonly string[]): Promise<T>;
/** Build from an open source. relations gives each index its own already typed rows. */
export declare function configuredOn<Q>({ db, schema, relation, input }: Context, config: BuildConfig<Q>, relations?: Record<string, string>, report?: Parameters<typeof buildTables>[6]["report"]): Promise<{
    target: {
        range: boolean;
        latencyMs: number | null;
        maxFiles: number;
        maxFile: number;
        maxReadBytes: number;
    };
    assetLayouts: Record<string, Record<string, unknown>> | undefined;
    fileBudget: {
        queries: number;
        increasedQueries: number | null;
        limit: number;
        used: number;
        manifest: number;
        directories: number;
        allocation: Record<string, number> | undefined;
        constrained: Record<string, {
            requested: number;
            planned: number;
        }>;
        directoryCosts: Record<string, {
            baseline?: {
                latencyMs: number;
                bytesPerSecond: number;
                stageBytes: number;
                reason: string;
                pages: number;
            } | undefined;
            inlineBytes: number;
            externalBytes: number;
            wholeBytes: number;
            splitBytes: number;
            indexBytes: number;
            candidatePages: number;
            chosen: {
                latencyMs: number;
                bytesPerSecond: number;
                stageBytes: number;
                reason: string;
                pages: number;
            };
        }>;
        bucketOverrides: Record<string, {
            defaultBuckets: number;
            buckets: number;
        }>;
    };
    passes: {
        seconds: number;
        verifySeconds: number;
        maxRSSKiB: number;
        bytes: number;
        files: number;
        maxFile: number;
        maxSkew: number;
        parts: Record<string, {
            bytes: number;
            files: number;
            maxFile: number;
            skew: number;
        }>;
    }[];
    differentFiles: number | null;
    checked: Record<string, number>;
    publish?: ((put: (key: string, data: Uint8Array) => Promise<unknown>) => Promise<void>) | undefined;
    count: number;
    bytes: number;
}>;
export declare function check<Q>(config: BuildConfig<Q>): Promise<void>;

import { type Target } from "./target.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { Tables } from "./search.js";
import { type WritePlanner } from "./planner/write.js";
type Summary = {
    fileBudget: {
        limit: number;
        used: number;
        constrained: object;
    };
};
export declare function build(db: DuckDBConnection, tables: Tables, schema: string, root: string, version: string, created_at: string | null, options: {
    destination: Target;
    assets?: Record<string, import("./engine.js").AssetEngine>;
    logical?: Record<string, import("./logical.js").LogicalSchema>;
    format?: "json" | "parquet";
    planner?: WritePlanner;
    overrides?: import("./planner/write.js").Overrides;
    sourceBytes?: number;
    available?: ReadonlySet<string>;
    prepare?: (selected: Tables) => Promise<Record<string, string>>;
    columns?: Record<string, readonly (readonly string[])[]>;
    replay?: (directory: string, unlimited: boolean) => Promise<import("./check.js").Sample[]>;
    beforeSwitch?: (directory: string) => Promise<void>;
    /** Receives the audit summary instead of the log. */
    report?: (summary: Summary) => void;
}): Promise<{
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
export {};

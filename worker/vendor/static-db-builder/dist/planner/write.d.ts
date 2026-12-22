import { type DirectoryOptions } from "./directory-build.js";
import { type Target } from "../target.js";
import { type Layout } from "./reader.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import { limitsOf } from "./optimizer.js";
import { type Tables } from "./plan.js";
export type Overrides = Record<string, {
    layout: {
        zstdLevel?: number;
        directory?: DirectoryOptions;
        buckets?: number;
    };
}>;
export type WritePlanner = typeof defaultPlanner;
export declare function defaultPlanner({ db, tables: selected, schema, destination, version, sourceBytes, logical, layouts, limits: configured, }: {
    db: DuckDBConnection;
    tables: Tables;
    schema: string;
    destination: Target;
    version: string;
    sourceBytes?: number;
    logical?: Record<string, import("../logical.js").LogicalSchema>;
    layouts?: Overrides;
    limits?: ReturnType<typeof limitsOf>;
}): ({ out, temp, prepared, verify: verifyRows, unlimited, }: {
    out: string;
    temp: string;
    prepared: Record<string, string>;
    verify: boolean;
    unlimited?: boolean;
}) => Promise<{
    manifest: Layout;
    checkFile: (name: string, path: string, data: Uint8Array) => void;
    count: number;
    checked: Record<string, number>;
    verifyMs: number;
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
}>;

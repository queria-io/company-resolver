import { type ClientTarget, type Transport } from "./planner/transport.js";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { LogicalSchema } from "./logical.js";
/** A native index owns an isolated directory. Only its relative paths enter the release. */
export interface AssetEngine<Client = unknown> {
    engine: string;
    openAssets: typeof openAssets;
    logical: LogicalSchema;
    contract?: unknown;
    write(ctx: {
        db: DuckDBConnection;
        rows: string;
        out: string;
        limits: {
            maxReadBytes: number;
            maxFile: number;
        };
    }): Promise<void | Record<string, unknown>>;
    bindAssets(ctx: {
        layout?: Record<string, unknown>;
        files(relative: string): Promise<ArrayBuffer | null>;
        baseURL?: string;
    }): Client;
}
export declare function assetContract(index: AssetEngine): {
    engine: string;
    logical: LogicalSchema;
    contract: unknown;
};
export declare function splitIndexes<T extends object>(indexes: Record<string, T | AssetEngine>): {
    tables: Record<string, T>;
    assets: Record<string, AssetEngine<unknown>>;
};
/** Only native declarations import this path. Mixed builds share the resolved snapshot. */
export declare function openAssets(assets: Record<string, AssetEngine>, target: ClientTarget, io: Transport, existing?: Awaited<ReturnType<typeof nativeOnly>>): Promise<Record<string, unknown>>;
declare function nativeOnly(target: ClientTarget, io: Transport): Promise<{
    destination: import("./target.js").Target | {
        pin: {
            version: string;
        };
        reader?: {
            versions: readonly number[];
            formats: readonly ("json" | "parquet")[];
        };
        host: "workers-assets" | "r2" | import("./target.js").TargetPlugin;
        path: string;
        manifest: string;
        limits?: {
            maxFiles?: number;
            maxFile?: number;
            maxReadBytes?: number;
        };
    } | {
        pin: {
            version: string;
        };
        host: (Readonly<{
            delivery: "bundled" | "versioned";
            maxFiles: number | null;
            maxFile: number;
            range: boolean;
            latencyMs: number | null;
            reserveFiles?: number;
        }> | "workers-assets" | "r2") & ("r2" | (Readonly<{
            delivery: "bundled" | "versioned";
            maxFiles: number | null;
            maxFile: number;
            range: boolean;
            latencyMs: number | null;
            reserveFiles?: number;
        }> & {
            delivery: "versioned";
        }));
        path: string;
        reader?: {
            versions: readonly number[];
            formats: readonly ("json" | "parquet")[];
        } | undefined;
        manifest: string;
        limits?: {
            maxFiles?: number;
            maxFile?: number;
            maxReadBytes?: number;
        } | undefined;
    };
    pinned: Transport;
    manifest: import("./planner/transport.js").Manifest;
    result: Record<string, unknown>;
}>;
export {};

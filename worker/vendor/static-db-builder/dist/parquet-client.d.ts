export type { Transport } from "./planner/transport.js";
import { connect, type ClientTarget, type Transport } from "./planner/transport.js";
import { type Planner } from "./planner/plan.js";
import type { open, Tables, Index } from "./search.js";
import { openWith, type Read } from "./planner/reader.js";
export type Binding = Index & {
    features?: Parameters<typeof openWith>[0] & {
        preloadDirectory?: Parameters<typeof connect>[2];
    };
    bind(index: ReturnType<typeof open>, name: string, read: Read, stream: Read): unknown;
};
type Compose = {
    client(db: ReturnType<typeof open>, read: Read, stream: Read): unknown;
};
export declare function openTables(config: {
    indexes: Record<string, Binding>;
    auxiliary?: Tables;
    queries?: Record<string, Compose>;
    destination: ClientTarget;
    planner?: Planner;
    reader?: typeof open;
}, io: Transport): Promise<{
    result: Record<string, unknown>;
    manifest: import("./planner/transport.js").Manifest | (import("./planner/reader.js").Layout & {
        revision?: string;
    });
    pinned: Transport;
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
}>;

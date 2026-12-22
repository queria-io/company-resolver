/** Hard ceilings, plus optional local planning assumptions. */
export type TargetPlugin = Readonly<{
    delivery: "bundled" | "versioned";
    maxFiles: number | null;
    maxFile: number;
    range: boolean;
    latencyMs: number | null;
    reserveFiles?: number;
}>;
export declare const workersAssets: Readonly<{
    delivery: "bundled";
    maxFiles: number;
    reserveFiles: number;
    maxFile: number;
    range: false;
    latencyMs: null;
}>;
export declare const r2: Readonly<{
    delivery: "versioned";
    maxFiles: null;
    maxFile: number;
    range: true;
    latencyMs: null;
}>;
export declare function targetPlugin(host: Target["host"]): TargetPlugin;
export type Target = {
    reader?: {
        versions: readonly number[];
        formats: readonly ("json" | "parquet")[];
    };
    host: "workers-assets" | "r2" | TargetPlugin;
    path: string;
    manifest: string;
    limits?: {
        maxFiles?: number;
        maxFile?: number;
        maxReadBytes?: number;
    };
    pin: {
        version: string;
    } | {
        bundled: true;
    };
};
export declare const currentKey = "current.json";
export declare function revisionRoot(revision: string): string;
export declare function prefix(target: Target): string;
export declare function location(target: Target, name: string): string;
export declare function assertReadable(target: Target, layout: {
    sdb: number;
    format?: "json" | "parquet";
}): void;

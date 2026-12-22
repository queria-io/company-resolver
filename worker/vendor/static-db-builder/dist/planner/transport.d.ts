import type { Layout, Read, RangeRead } from "./reader.js";
import { type Target, type TargetPlugin } from "../target.js";
export type Manifest = Layout & {
    revision?: string;
};
type Files = (path: string) => Promise<ArrayBuffer | null>;
export type Transport = {
    manifest?: Manifest;
    files: Files;
    baseURL?: string;
    onRead?: (path: string, bytes: number) => void;
    range?: RangeRead;
} | {
    manifest: Manifest;
    assets?: Files;
    read: Read;
    stream?: Read;
    range?: RangeRead;
};
export declare const tableOf: (destination: Target, path: string) => string;
/** Rows as stored, before the logical types are applied. */
export declare function decodeFile<T>(manifest: Manifest, name: string, file: ArrayBuffer): Promise<T[]>;
export declare function loadManifest(destination: Target, files: Files): Promise<Manifest>;
export type ClientTarget = Target | (Omit<Target, "pin"> & {
    host: "r2" | (TargetPlugin & {
        delivery: "versioned";
    });
    pin: {
        current: true;
    };
});
export declare function resolveClient(target: ClientTarget, io: Transport): Promise<{
    destination: {
        pin: {
            version: string;
        };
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
    io: {
        manifest?: Manifest;
        files: Files;
        baseURL?: string;
        onRead?: (path: string, bytes: number) => void;
        range?: RangeRead;
    };
    revision: any;
    hints: Set<string>;
} | {
    destination: Target;
    io: Transport;
    revision?: undefined;
    hints?: undefined;
}>;
export declare function preloadDirectory(destination: Target, io: Transport, sorted?: string[]): Promise<{
    manifest: Manifest | (Layout & {
        revision?: string;
    });
    directoryFiles: ((path: string) => Promise<ArrayBuffer | null>) | undefined;
}>;
export declare function connect(destination: Target, io: Transport, sorted?: typeof preloadDirectory, names?: string[]): Promise<{
    manifest: Manifest | (Layout & {
        revision?: string;
    });
    read: Read;
    stream: Read;
    range: RangeRead | undefined;
    directoryFiles: ((path: string) => Promise<ArrayBuffer | null>) | undefined;
}>;
export {};

import { type Directory, type DirectoryFiles } from "./directory.js";
import type { Columns } from "./schema.js";
import { type Target } from "../target.js";
import type { RangeIndex, RangeRead } from "./ranges.js";
export type { RangeRead };
export type Read = (<T>(path: string) => Promise<T[]>) & {
    range?: RangeRead;
    uncached?: boolean;
};
export type Partition = {
    kind: "sorted";
    key: string;
} | {
    kind: "hash";
    key: string;
    buckets: number;
} | {
    kind: "filtered";
    group: string;
    column: string;
    nullBucket?: boolean;
    blankValues?: true;
    buckets: number;
} | {
    kind: "plain";
};
export declare const filteredTable: (name: string) => string;
export type Layout = {
    assetLayouts?: Record<string, Record<string, unknown>>;
    assets?: Record<string, ReturnType<typeof import("../engine.js").assetContract>>;
    directories?: Record<string, Directory>;
    bounds?: Record<string, {
        min: string;
        max: string;
    }[]>;
    zstd?: Record<string, {
        defaultLevel: number;
        level: number;
    }>;
    allocation?: Record<string, number>;
    filtered?: Record<string, Record<string, number>>;
    logical?: Record<string, import("../logical.js").LogicalSchema>;
    format?: "json" | "parquet";
    sdb: number;
    columns?: Columns;
    version: string;
    large?: Record<string, Record<string, number>>;
    ranges?: Record<string, Record<string, RangeIndex>>;
    tables: Record<string, Partition & {
        path: string;
        hash?: string;
        filterBy?: string;
    }>;
};
type Part = Layout["tables"][string];
type Parts = Map<string, Part>;
type Features = {
    sorted?: typeof sortedReader;
    filtered?: typeof filteredReader;
};
export declare function open(layout: Layout, target: Target, range?: RangeRead, load?: DirectoryFiles): {
    startsWith: <T>(read: Read, name: string, prefix: string) => Promise<T[]>;
    all<T>(read: Read, name: string): Promise<T[]>;
    getMany: <T>(read: Read, name: string, keys: readonly string[], filters?: ReadonlySet<string>) => Promise<T[]>;
    get<T>(read: Read, name: string, key: string, filters?: ReadonlySet<string>): Promise<T[]>;
    groups: <T>(read: Read, name: string, group: number, codes?: ReadonlySet<string>) => Promise<T[]>[];
    group: <T>(read: Read, name: string, group: number, bucket: number) => Promise<T[]>;
    bucket: (name: string, code: string) => number;
    filterValue: <T>(read: Read, name: string, group: number, code: string) => Promise<T[]>;
};
export declare function openWith(features: Features, layout: Layout, target: Target, range?: RangeRead, load?: DirectoryFiles): {
    startsWith: <T>(read: Read, name: string, prefix: string) => Promise<T[]>;
    all<T>(read: Read, name: string): Promise<T[]>;
    getMany: <T>(read: Read, name: string, keys: readonly string[], filters?: ReadonlySet<string>) => Promise<T[]>;
    get<T>(read: Read, name: string, key: string, filters?: ReadonlySet<string>): Promise<T[]>;
    groups: <T>(read: Read, name: string, group: number, codes?: ReadonlySet<string>) => Promise<T[]>[];
    group: <T>(read: Read, name: string, group: number, bucket: number) => Promise<T[]>;
    bucket: (name: string, code: string) => number;
    filterValue: <T>(read: Read, name: string, group: number, code: string) => Promise<T[]>;
};
export declare function sortedReader(tables: Parts, suffix: string, layout: Layout, target: Target, range?: RangeRead, load?: DirectoryFiles): {
    startsWith<T>(read: Read, name: string, prefix: string): Promise<T[]>;
};
export declare function filteredReader(tables: Parts, suffix: string): {
    groups: <T>(read: Read, name: string, group: number, codes?: ReadonlySet<string>) => Promise<T[]>[];
    group: <T>(read: Read, name: string, group: number, bucket: number) => Promise<T[]>;
    bucket(name: string, code: string): number;
    filterValue<T>(read: Read, name: string, group: number, code: string): Promise<T[]>;
};

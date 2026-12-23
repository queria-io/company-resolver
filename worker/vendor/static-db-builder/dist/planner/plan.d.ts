import type { Index, Access } from "../access.js";
import { type Target } from "../target.js";
import { open, type Layout, type Partition, type Read } from "./reader.js";
export { hash } from "./layout.js";
export type Tables = Record<string, (Partition | {
    kind: "hash";
    key: string;
    buckets: "auto";
} | (Omit<Extract<Partition, {
    kind: "filtered";
}>, "buckets"> & {
    buckets: "auto";
})) & {
    order: readonly string[];
    logical?: import("../logical.js").LogicalSchema;
    optional?: boolean;
    /** Related keys read together. Size this derived table independently of the source. */
    batchSize?: number;
    secondary?: boolean;
    unfiltered?: {
        table: string;
        column: string;
        max: number;
    };
    blankValues?: true;
    filterBy?: string;
}>;
export declare function layoutOf(tables: Tables, version: string, target: Target, resolveCount?: (name: string) => number): Layout;
export declare function verifyLayout(tables: Tables, actual: Layout & {
    columns?: Record<string, readonly (readonly string[])[]>;
}, target: Target, expectedColumns?: Record<string, readonly (readonly string[])[]>): string;
export declare function compareLayout(tables: Tables, actual: Layout, target: Target, expectedColumns?: Record<string, readonly (readonly string[])[]>): string;
export { open, type Read, type Target };
export declare function physical(a: Access): Tables[string];
export declare function automatic(tables: Tables): boolean;
export declare function plan(indexes: Record<string, Index>, other?: Tables): Tables;
export declare function buckets(rows: number): number;
export declare function schemas(tables: Tables, logical: Record<string, import("../logical.js").LogicalSchema>): {
    [x: string]: import("../logical.js").LogicalSchema;
};
export declare const readPlanner: {
    plan: typeof plan;
    schemas: typeof schemas;
    verify: typeof verifyLayout;
    open: typeof open;
};
export type Planner = Partial<typeof readPlanner>;

import { type Target } from "../target.js";
export declare const defaultReadBytes: number;
export declare function limitsOf(target: Target): {
    range: boolean;
    latencyMs: number | null;
    maxFiles: number;
    maxFile: number;
    maxReadBytes: number;
};
export declare function lookupPlan(bytes: number, slots: number, maxFile: number, maxReadBytes?: number, range?: boolean): {
    buckets: number;
    partial: boolean;
};
export declare function batchPlan(bytes: number, slots: number, limits: ReturnType<typeof limitsOf>, batchSize: number): {
    buckets: number;
    partial: boolean;
};
export declare function filterPlan(stats: {
    bytes: number;
    largest: number;
    values: number;
    groups: number;
    nullGroups: number;
}, slots: number, limits: ReturnType<typeof limitsOf>): {
    requested: number;
    buckets: number;
};

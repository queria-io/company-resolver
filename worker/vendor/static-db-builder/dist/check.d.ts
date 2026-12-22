import type { Read, RangeRead } from "./planner/reader.js";
type Load = <V>(path: string, stage: number) => Promise<V[]>;
export declare function waves<T>(run: (read: Read, uncached: Read, fetchAsset: <V>(task: () => Promise<V>) => Promise<V>) => Promise<T>, load: Load, range?: RangeRead, trace?: number[]): Promise<{
    answer: Awaited<T>;
    stages: number;
    reads: number;
}>;
export type Sample = {
    answer: string;
    stages: number;
    reads: number;
    bytes: number;
    weight?: number;
    byStage?: readonly number[];
};
export declare function checkExact(base: readonly Sample[], trial: readonly Sample[]): void;
export declare function check(base: readonly Sample[], trial: readonly Sample[], growth?: number): void;
export declare function checkReads(base: Sample[], trial: Sample[], sentinels?: number[], growth?: number): void;
export declare function checkPrefix(base: readonly Sample[], trial: readonly Sample[]): void;
export {};

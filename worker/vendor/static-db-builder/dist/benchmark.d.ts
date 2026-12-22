import type { SourceConfig } from "./sources/source.js";
import { type BuildConfig } from "./build.js";
type Input = {
    q: string;
    limit: number;
    where?: Record<string, string>;
    expected?: string[];
};
export type Comparison = {
    index: string;
    id: string;
    candidates: Record<string, string>;
    inputs: Input[];
    delayMs?: number;
};
type Hit = {
    row: Record<string, unknown>;
};
export declare function assess(input: Input, hits: Hit[], id: string): {
    ids: unknown[];
    errors: string[];
};
export declare function benchmark(settings: SourceConfig & Pick<BuildConfig<unknown>, "destination">, config: Comparison): Promise<{
    version: any;
    delayMs: number;
    queries: number;
    candidates: {
        passed: boolean;
        failures: {
            input: Input;
            errors: string[];
        }[];
        readerGzip: number;
        loadedCodeGzip: number;
        reads: {
            total: number;
            p50: number;
            p95: number;
        };
        bytes: {
            total: number;
            p50: number;
            p95: number;
        };
        estimatedStages: {
            total: number;
            p50: number;
            p95: number;
        };
        ms: {
            total: number;
            p50: number;
            p95: number;
        };
        samples: {
            ms: number;
            requests: number;
            bytes: number;
            estimatedStages: number;
        }[];
        name: string;
        layout: any;
        indexBytes: number;
        files: number;
        buildMs: number;
    }[];
    differences: {
        input: Input;
        ids: {
            [k: string]: unknown[];
        };
    }[];
}>;
export {};

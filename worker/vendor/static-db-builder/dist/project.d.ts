import type { Config } from "./config.js";
/** Config files that name columns by string. Declarations in code hold functions instead. */
export declare function isProject(config: object): config is Config;
export declare function buildProject(config: Config, { update }?: {
    update?: boolean | undefined;
}): Promise<{
    output: string;
    target: {
        range: boolean;
        latencyMs: number | null;
        maxFiles: number;
        maxFile: number;
        maxReadBytes: number;
    };
    assetLayouts: Record<string, Record<string, unknown>> | undefined;
    fileBudget: {
        queries: number;
        increasedQueries: number | null;
        limit: number;
        used: number;
        manifest: number;
        directories: number;
        allocation: Record<string, number> | undefined;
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
    };
    passes: {
        seconds: number;
        verifySeconds: number;
        maxRSSKiB: number;
        bytes: number;
        files: number;
        maxFile: number;
        maxSkew: number;
        parts: Record<string, {
            bytes: number;
            files: number;
            maxFile: number;
            skew: number;
        }>;
    }[];
    differentFiles: number | null;
    checked: Record<string, number>;
    publish?: ((put: (key: string, data: Uint8Array) => Promise<unknown>) => Promise<void>) | undefined;
    count: number;
    bytes: number;
}>;
export declare function checkProject(config: Config): Promise<void>;

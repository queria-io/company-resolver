import { type Bound } from "./directory.js";
export type DirectoryOptions = {
    latencyMs?: number;
    bytesPerSecond?: number;
};
export declare function encodeDirectory(parts: Bound[], version: string, maxFile: number, slots: number, override?: DirectoryOptions, name?: string, targetLatencyMs?: number | null): {
    cost: {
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
    };
    info: {
        files: number;
        pages: {
            first: number;
            bytes: number;
            min?: string;
            max?: string;
        }[];
    };
    data: Buffer<ArrayBufferLike>[];
};

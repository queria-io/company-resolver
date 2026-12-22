export type Limits = {
    maxFiles: number;
    maxFile: number;
};
export declare function enforce(s: {
    files: number;
    maxFile: number;
}, limits: Limits): void;
export declare function scan(root: string, manifest: string, inspect?: (table: string, name: string, data: Uint8Array) => void, directories?: Record<string, number>, json?: boolean, native?: ReadonlySet<string>): {
    columns: Record<string, string[][]>;
    inventory: Map<string, string>;
    finish(body: string): {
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
    };
};
export declare function compare(a: Map<string, string>, b: Map<string, string>): number;

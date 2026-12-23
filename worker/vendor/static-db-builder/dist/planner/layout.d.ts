export declare function hash(key: string | bigint, n: number): number;
export declare function bucketTransform(n: number): string;
export declare function size(n: number): number;
/** Column and relation names. Callers always quote them in SQL. */
export declare function identifier(s: string): string;
/** Names that become paths and URLs. */
export declare function fileName(s: string): string;

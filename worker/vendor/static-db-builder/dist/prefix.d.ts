import { preloadDirectory } from "./planner/transport.js";
import { sortedReader } from "./planner/reader.js";
import type { PrepareContext } from "./prepare.js";
import type { Access } from "./access.js";
import type { Read, open } from "./planner/reader.js";
import { type Table, type Column, type LogicalSchema, type Row } from "./logical.js";
export declare function all<S extends LogicalSchema>(table: Table<S>, options?: {
    optional?: boolean;
    order?: readonly Column<NoInfer<S>>[];
}): {
    kind: "plain";
    order: string[];
    logical: S;
    optional?: boolean;
};
export declare function all(column: string, options?: {
    optional?: boolean;
}): {
    kind: "plain";
    order: string[];
    optional?: boolean;
};
/** Point reads from an already materialized catalog relation. */
export declare function lookup(key: string, options: {
    order: readonly string[];
}): {
    kind: "hash";
    key: string;
    buckets: "auto";
    secondary: boolean;
    order: readonly string[];
};
/** Sorted by the prefix column, then by the requested tie breakers. */
export declare function prefix<S extends LogicalSchema>(column: Column<S> & {
    kind: "text";
}, options?: {
    order?: readonly Column<NoInfer<S>>[];
}): ReturnType<typeof sorted<Row<S>>> & {
    logical: S;
};
export declare function prefix<R extends object = Record<string, unknown>>(table: string, column: keyof R & string, options: {
    order: readonly string[];
}): ReturnType<typeof sorted<R>>;
declare function sorted<R extends object = Record<string, unknown>>(table: string | undefined, column: keyof R & string, options: {
    order: readonly string[];
}): {
    features: {
        sorted: typeof sortedReader;
        preloadDirectory: typeof preloadDirectory;
    };
    prepare: (name: string, { rows, primaryTable }: PrepareContext) => Record<string, string>;
    tables(name: string): Record<string, Access>;
    bind(db: ReturnType<typeof open>, name: string, read: Read): (query: string) => Promise<R[]>;
};
export {};

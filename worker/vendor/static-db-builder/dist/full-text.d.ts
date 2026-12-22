import { regionReader } from "./planner/reader.js";
import type { PrepareContext } from "./prepare.js";
import { type LogicalSchema, type Column, type Row, type Value } from "./logical.js";
import type { Access, Match } from "./access.js";
import type { Read, open } from "./planner/reader.js";
/** One logical row. Terms are unique, in first-match order. */
export type TextMatch<R> = {
    row: R;
    score: number;
    matchedTerms: string[];
};
export type TextQuery<Q, R> = {
    (q: Q, options: {
        includeUnfiltered: true;
    }): Promise<TextCandidates<R>>;
    (q: Q, options?: {
        includeUnfiltered?: false;
    }): Promise<TextMatch<R>[]>;
};
export type TextResult<R, Both extends boolean> = Both extends true ? TextCandidates<R> : TextMatch<R>[];
export type TextCandidates<R> = {
    unfiltered: TextMatch<R>[];
    filtered: TextMatch<R>[];
    /** Score for matching every selected term. Null if the dictionary recognized none. */
    queryScore: number | null;
};
export type TextOperations<Q, R> = {
    prepare(q: Q): Promise<{
        execute<Both extends boolean>(includeUnfiltered: Both): Promise<TextResult<R, Both>>;
    }>;
};
export declare function bigram(value: string): string[];
type Options<Q, R> = Match<Q, R> & {
    rows?: number;
    document: string;
    filterBy: string;
    regions: (q: Q) => ReadonlySet<string>;
    /** Required. Higher values consider more bigrams and may fetch more files. */
    maxTerms: number;
    /** Required cumulative document frequency. Above it, search only the requested regions. */
    nationalDfLimit: number;
    tokenize: "bigram";
    projection?: readonly string[];
};
type TextOptions<S extends LogicalSchema, F extends keyof S & string> = {
    document: Column<S> & {
        kind: "integer" | "bigint" | "text";
    };
    filterBy: Column<S, F> & {
        kind: "text";
    };
};
export declare function fullText<S extends LogicalSchema, F extends keyof S & string, C extends Column<S> & {
    kind: "text";
}>(column: C & Column<S>, opts: TextOptions<NoInfer<S>, F>): ReturnType<typeof typedText<S, F>>;
export declare function fullText<Q, R>(key: string, opts: Options<Q, R>): ReturnType<typeof termsIndex<Q, R>>;
declare function typedText<S extends LogicalSchema, F extends keyof S & string>(column: Column<S>, opts: TextOptions<S, F>): {
    logical: S;
    tables(name: string): Record<string, Access>;
    features: {
        regional: typeof regionReader;
    };
    prepare(name: string, { db, rows, documents }: PrepareContext): Promise<{
        [k: string]: string;
    }>;
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextQuery<{
        text: string;
        where?: Record<F, NonNullable<Value<S[F]>>>;
    }, Row<S>>;
    operations(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextOperations<{
        text: string;
        where?: Record<F, NonNullable<Value<S[F]>>>;
    }, Row<S>>;
};
declare function termsIndex<Q, R>(key: string, opts: Options<Q, R>, substring?: boolean): {
    features: {
        regional: typeof regionReader;
    };
    tables(name: string): Record<string, Access>;
    prepare(name: string, { db, rows, documents }: PrepareContext): Promise<{
        [k: string]: string;
    }>;
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextQuery<Q, R>;
    operations(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextOperations<Q, R>;
};
export {};

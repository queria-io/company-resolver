import { filteredReader } from "./planner/reader.js";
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
        queryScore: number | null;
        execute<Both extends boolean>(includeUnfiltered: Both): Promise<TextResult<R, Both>>;
    }>;
};
export declare function bigram(value: string): string[];
type Options<Q, R> = Match<Q, R> & {
    rows?: number;
    document?: string;
    filterBy?: string;
    filterValues: (q: Q) => ReadonlySet<string>;
    /** Required. Higher values consider more bigrams and may fetch more files. */
    maxTerms: number;
    /** Required cumulative document frequency. Above it, search only the requested filter values. */
    unfilteredDfLimit: number;
    tokenize: "bigram";
    projection?: readonly string[];
};
type TextOptions<S extends LogicalSchema, F extends keyof S & string> = {
    /** Column that identifies one document when several rows describe the same one. */
    document?: Column<S> & {
        kind: "integer" | "bigint" | "text";
    };
    filterBy?: Column<S, F> & {
        kind: "text";
    };
};
type PartialOptions = {
    match: "partial";
    /** Rarest terms to read per search. Default 8. */
    maxTerms?: number;
    /**
     * Documents to read without where, added up from the rarest term. Terms beyond it are
     * searched only within where. Requires filterBy.
     */
    unfilteredDfLimit?: number;
};
type Where<S extends LogicalSchema, F extends keyof S & string> = {
    /** Several values match any of them. An empty list matches nothing. */
    where?: {
        [K in F]: NonNullable<Value<S[K]>> | readonly NonNullable<Value<S[K]>>[];
    };
};
export type PartialResult<R> = {
    matches: TextMatch<R>[];
    /** Score of a row containing every selected term. Null if no term is known. */
    queryScore: number | null;
};
type TextColumn<S extends LogicalSchema> = Column<S> & {
    kind: "text";
};
export declare function fullText<S extends LogicalSchema, F extends keyof S & string = never, C extends TextColumn<S> = TextColumn<S>>(column: C & Column<S>, opts: TextOptions<NoInfer<S>, F> & PartialOptions): ReturnType<typeof partialText<S, F>>;
export declare function fullText<S extends LogicalSchema, F extends keyof S & string = never, C extends TextColumn<S> = TextColumn<S>>(column: C & Column<S>, opts?: TextOptions<NoInfer<S>, F> & {
    match?: "contains";
}): ReturnType<typeof containedText<S, F>>;
export declare function fullText<Q, R>(key: string, opts: Options<Q, R>): ReturnType<typeof termsIndex<Q, R>>;
type TypedQuery = {
    text: string;
    values: ReadonlySet<string>;
};
declare function containedText<S extends LogicalSchema, F extends keyof S & string>(column: Column<S>, opts: TextOptions<S, F>): {
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): ((text: string, options?: Where<S, F>) => Promise<TextMatch<Row<S>>[]>) & {
        preload: (text: string) => Promise<void>;
    };
    logical: S;
    tables(name: string): Record<string, Access>;
    features: {
        filtered: typeof filteredReader;
    } | {
        filtered?: undefined;
    };
    prepare(name: string, { db, rows, documents }: PrepareContext): Promise<{
        [k: string]: string;
    }>;
    operations(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextOperations<TypedQuery, Row<S>>;
};
declare function partialText<S extends LogicalSchema, F extends keyof S & string>(column: Column<S>, opts: TextOptions<S, F> & PartialOptions): {
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): ((text: string, options?: Where<S, F>) => Promise<PartialResult<Row<S>>>) & {
        preload: (text: string) => Promise<void>;
    };
    logical: S;
    tables(name: string): Record<string, Access>;
    features: {
        filtered: typeof filteredReader;
    } | {
        filtered?: undefined;
    };
    prepare(name: string, { db, rows, documents }: PrepareContext): Promise<{
        [k: string]: string;
    }>;
    operations(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextOperations<TypedQuery, Row<S>>;
};
declare function termsIndex<Q, R>(key: string, opts: Options<Q, R>, substring?: boolean): {
    features: {
        filtered: typeof filteredReader;
    } | {
        filtered?: undefined;
    };
    tables(name: string): Record<string, Access>;
    prepare(name: string, { db, rows, documents }: PrepareContext): Promise<{
        [k: string]: string;
    }>;
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextQuery<Q, R>;
    operations(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): TextOperations<Q, R>;
};
export {};

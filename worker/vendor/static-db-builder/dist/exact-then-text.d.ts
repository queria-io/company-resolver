import type { Read, open } from "./search.js";
import type { TextOperations, TextResult } from "./full-text.js";
type Resolve<Q, R, A, C, Both extends boolean> = {
    includeUnfiltered?: Both;
    resolveExact(q: Q, matches: R[]): A | null;
    context?(q: Q, matches: R[], lookup: (key: string) => Promise<R[]>): Promise<C>;
    resolveText(q: Q, matches: R[], candidates: TextResult<R, Both>, context: C | undefined): A;
};
type Reader = ReturnType<typeof open>;
type ExactAccess<Q, R> = {
    bind(db: Reader, name: string, read: Read): (q: Q) => Promise<R[]>;
    lookup(db: Reader, name: string, read: Read): (q: Q, key: string) => Promise<R[]>;
};
type TextAccess<Q, R> = {
    operations(db: Reader, name: string, read: Read, stream: Read): TextOperations<Q, R>;
};
/** Compose two named indexes. Only preparation can be speculative. */
export declare function exactThenText<E extends string, T extends string, Q, R>(indexes: Record<E, ExactAccess<Q, R>> & Record<T, TextAccess<Q, R>>, options: {
    exact: E;
    text: T;
    prefetch?: boolean | ((q: Q) => boolean);
    overrides?: {
        concurrency?: number;
    };
}): (<A, C = never, Both extends boolean = false>(db: ReturnType<typeof open>, read: Read, queries: readonly Q[], resolve: Resolve<Q, R, A, C, Both>, stream?: Read) => Promise<A[]>) & {
    client: (db: ReturnType<typeof open>, read: Read, stream: Read) => <A, C = never, Both extends boolean = false>(queries: readonly Q[], resolve: Resolve<Q, R, A, C, Both>) => Promise<A[]>;
};
export {};

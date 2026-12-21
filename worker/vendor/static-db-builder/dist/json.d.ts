import { openAssets } from "./engine.js";
import { type Request, type SearchInput, type ArticleOptions, type Assets, type Output } from "./articles.js";
import { type LogicalSchema, type Table } from "./logical.js";
export declare function json<S extends LogicalSchema, K extends keyof S & string, F extends keyof S & string = never>(table: Table<S>, options: ArticleOptions<S, F, K>): {
    openAssets: typeof openAssets;
    engine: string;
    logical: S;
    contract: {
        fields: string[];
        filterBy: string[];
        select: string[];
        language: string;
    };
    capabilities: {
        match: string;
        score: boolean;
        filterBeforeK: boolean;
    };
    write: (ctx: Output) => Promise<void>;
    bindAssets(ctx: Assets): {
        native: () => Promise<import("./articles.js").Document[]>;
        attach(_input: SearchInput): () => void;
        search(q: string, opts?: Request<F>): Promise<{
            row: Record<K, string>;
        }[]>;
    };
};

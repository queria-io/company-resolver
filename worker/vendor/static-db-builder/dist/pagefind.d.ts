import { openAssets } from "./engine.js";
import { type Request, type SearchInput, type ArticleOptions, type Assets, type Output } from "./articles.js";
import { type LogicalSchema, type Table } from "./logical.js";
type Ranking = Partial<Record<"termFrequency" | "termSimilarity" | "pageLength" | "termSaturation", number>>;
type Pagefind = {
    init(): Promise<void>;
    preload(q: string): Promise<void>;
    destroy(): void;
    search(q: string, opts?: {
        filters?: Record<string, string>;
    }): Promise<{
        results: {
            data(): Promise<{
                raw_url: string;
                excerpt: string;
            }>;
        }[];
    }>;
};
export declare function pagefind<S extends LogicalSchema, K extends keyof S & string, F extends keyof S & string = never>(table: Table<S>, options: ArticleOptions<S, F, K> & {
    projection?: "grouped";
    ranking?: Ranking;
}): {
    openAssets: typeof openAssets;
    engine: string;
    logical: S;
    contract: {
        projection: string;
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
    settings: {
        required: {
            fields: string[];
            filterBy: string[];
            select: string[];
            language: string;
        };
        automatic: {
            projection: string;
            basePath: string;
            init: string;
            preload: string;
        };
        tunable: {
            ranking: Partial<Record<"termFrequency" | "termSimilarity" | "pageLength" | "termSaturation", number>>;
        };
    };
    write: (ctx: Output) => Promise<{
        mode: string;
        bytes: number;
        limit: number;
        files: number;
        starts?: undefined;
    } | {
        mode: string;
        bytes: number;
        limit: number;
        files: number;
        starts: number[];
    }>;
    bindAssets(ctx: Assets): {
        native: () => Promise<Pagefind>;
        attach: (input: SearchInput) => () => void;
        search: ((q: string, opts?: Request<F>) => Promise<{
            row: Record<K, string>;
        }[]>) & {
            warmup: () => Promise<void>;
            preload: (q: string) => Promise<void>;
        };
    };
};
export {};

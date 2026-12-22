import type { SearchCheck } from "./queries.js";
import type { SourcePlugin } from "./sources/source.js";
import type { Overrides } from "./planner/write.js";
export { csv, parquet } from "./sources/files.js";
export { fdl } from "./sources/fdl.js";
export { httpPublished } from "./queries.js";
/** DuckDB sort expressions, such as a column name or "length(title)". */
type Order = {
    order?: readonly string[];
};
export type TextSettings = Order & {
    /** Text column whose values can be passed as where when searching. */
    filterBy?: string;
    /** Column that identifies one document when several rows describe the same one. */
    document?: string;
} & ({
    match?: "contains";
} | {
    /** Return rows sharing some of the two-character terms, with a score. */
    match: "partial";
    /** Rarest terms to read per search. Default 8. */
    maxTerms?: number;
    /**
     * Documents to read without where, added up from the rarest term. Terms beyond it are
     * searched only within where. Requires filterBy.
     */
    unfilteredDfLimit?: number;
});
export type IndexSetting = ({
    type: "exact";
    column: string;
} & Order) | ({
    type: "prefix";
    column: string;
} & Order) | ({
    type: "all";
} & Order) | ({
    type: "fullText";
    column: string;
} & TextSettings);
/** Rows whose column equals the value. */
export declare const exact: (column: string, options?: Order) => IndexSetting;
/** Rows whose column starts with the text. */
export declare const prefix: (column: string, options?: Order) => IndexSetting;
/** Rows whose column contains the text. */
export declare const fullText: (column: string, options?: TextSettings) => IndexSetting;
/** Every row, in one file. */
export declare const all: (options?: Order) => IndexSetting;
export type Config<Q = unknown> = {
    source: SourcePlugin;
    /** Catalog schema that holds the tables. Default "main". */
    schema?: string;
    /** Searches by table name. A single unnamed file can take any name. */
    indexes: Record<string, Record<string, IndexSetting>>;
    /** Columns to publish, by table. Default: every column. */
    select?: Record<string, readonly string[]>;
    /** Directory served by the site. Default "./public". */
    outDir?: string;
    /** Generated TypeScript for the app. Default "./src/sdb.generated.ts". */
    output?: string;
    /** Where the files are served from. Default: Workers static assets under data/. */
    target?: {
        host: "workers-assets" | "r2";
        path?: string;
        manifest?: string;
    };
    format?: "json" | "parquet";
    tables?: Overrides;
    check?: SearchCheck<Q, any, any> | false;
};

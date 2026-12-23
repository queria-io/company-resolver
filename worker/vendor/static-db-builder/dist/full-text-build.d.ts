import type { DuckDBConnection } from "@duckdb/node-api";
type TextSource = {
    key: string;
    id?: string;
    filterBy?: string;
    documents?: number;
    projection?: readonly string[];
};
export declare function prepareText(db: DuckDBConnection, source: string, options: TextSource, names: {
    dictionary: string;
    postings: string;
}): Promise<{
    [k: string]: string;
}>;
export {};

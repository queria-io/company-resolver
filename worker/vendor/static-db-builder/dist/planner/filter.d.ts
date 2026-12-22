import type { DuckDBConnection } from "@duckdb/node-api";
import type { Tables } from "./plan.js";
export declare function splitFiltered(db: DuckDBConnection, name: string, t: Tables[string], prepared: Record<string, string>, temp: string, limit: number, postingCodec: string): Promise<{
    routes: Record<string, number>;
    whole: string[];
    sub: string;
    stats: {
        bytes: number;
        largest: number;
    };
}>;

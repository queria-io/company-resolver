import type { DuckDBConnection } from "@duckdb/node-api";
import { type AssetEngine } from "./engine.js";
import type { Layout } from "./planner/reader.js";
export declare function writeAssets(db: DuckDBConnection, out: string, assets: Record<string, AssetEngine>, manifest: Layout, limits: {
    maxReadBytes: number;
    maxFile: number;
}): Promise<Set<string>>;

import { type Sample } from "./check.js";
import { verifyLayout, type Tables, type Target } from "./search.js";
import { createTableClient as createClient } from "./client.js";
import type { RangeRead } from "./planner/reader.js";
export type Files = ((path: string) => Promise<ArrayBuffer | null>) & {
    range?: RangeRead;
};
export type Published = {
    manifest: Parameters<typeof verifyLayout>[1];
    read: Files;
};
export declare function published(reference: SearchCheck<unknown>["reference"], target: Target): Promise<Published | null>;
type ClientConfig = Parameters<typeof createClient>[0];
type CheckClient = Omit<ClientConfig, "destination" | "indexes"> & {
    indexes: Record<string, object>;
};
export type SearchCheck<Q, D = unknown, P = unknown> = {
    reference: string | null | (() => Promise<Published>);
    /** JSON lines, one query per line. The first query of each file also gets an individual budget. */
    inputs: readonly (string | URL)[];
    maxGrowth?: number;
    /** Runs once for each version and is not measured. Return what answer needs, such as lookup tables. */
    prepare?(db: D): Promise<P>;
    /** Measured. Each query gets a new client with an empty cache. */
    answer(db: D, query: Q, prepared: P): Promise<unknown>;
};
export declare function checkSearch<Q, D, P>(check: SearchCheck<Q, D, P>, directory: string, tables: Tables, client: CheckClient, destination: Target, columns?: Record<string, readonly (readonly string[])[]>, verify?: typeof verifyLayout, measurementOnly?: boolean): Promise<Sample[]>;
export declare function httpPublished(base: URL, token: string, destination: Target, get?: typeof fetch): () => Promise<Published>;
export {};

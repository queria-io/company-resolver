import { type AssetEngine } from "./engine.js";
import { openTables, type Binding } from "./parquet-client.js";
import type { open, Tables } from "./search.js";
import type { Read } from "./planner/reader.js";
import type { LogicalSchema, Row } from "./logical.js";
export type { Transport } from "./planner/transport.js";
import type { ClientTarget, Transport } from "./planner/transport.js";
type Engine = (Binding & {
    openTables?: typeof openTables;
}) | AssetEngine;
type Compose = {
    client(db: ReturnType<typeof open>, read: Read, stream: Read): unknown;
};
type Bound<F extends Compose> = ReturnType<F["client"]>;
type Client<I extends Record<string, Engine>, A extends Tables, C extends Record<string, Compose>> = {
    [K in keyof I]: I[K] extends AssetEngine<infer R> ? R : I[K] extends Binding ? ReturnType<I[K]["bind"]> : never;
} & {
    [K in keyof C]: Bound<C[K]>;
} & {
    [K in keyof A]: A[K] extends {
        kind: "plain";
    } ? A[K] extends {
        logical: infer S extends LogicalSchema;
    } ? {
        all(): Promise<Row<S>[]>;
    } : {
        all<T = unknown>(): Promise<T[]>;
    } : {
        get<T = unknown>(key: string): Promise<T[]>;
    };
};
export { readPlanner, type Planner } from "./planner/plan.js";
import { type Planner } from "./planner/plan.js";
export { loadManifest, type Manifest } from "./planner/transport.js";
type Config<I, A, C> = {
    indexes: I;
    auxiliary?: A;
    queries?: C;
    destination: ClientTarget;
    planner?: Planner;
    reader?: typeof open;
};
export declare function createClient<I extends Record<string, (Binding & {
    openTables: typeof openTables;
}) | AssetEngine>, A extends Tables = {}, C extends Record<string, Compose> = {}>(config: Config<I, A, C>, io: Transport): Promise<Client<I, A, C>>;
/** Lower-level table declarations and custom reader tests, without engine groups. */
export declare function createTableClient<I extends Record<string, Engine>, A extends Tables = {}, C extends Record<string, Compose> = {}>(config: Config<I, A, C>, io: Transport): Promise<Client<I, A, C>>;
/** Read index files over HTTP. Pass a binding's fetch to read Workers static assets. */
export declare function httpFiles(base?: string | URL, fetcher?: (url: string) => Promise<Response>): (path: string) => Promise<ArrayBuffer | null>;

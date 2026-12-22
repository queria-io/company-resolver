import { type SourcePlugin, type Catalog } from "./source.js";
export declare function fdl<S extends {
    text(key: string): Promise<string | null>;
}>(url: string, client: {
    httpStore(url: string): S;
    resolve(store: S, ref: string): Promise<string>;
    readVersion?(store: S, id: string): Promise<{
        record: {
            id: string;
            created_at: string;
        };
    }>;
}, { version: pinned }?: {
    version?: string;
}): (() => Promise<Catalog>) & SourcePlugin;

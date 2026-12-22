import { type Column, type LogicalSchema, type Table } from "./logical.js";
import type { AssetEngine } from "./engine.js";
export type Document = Record<string, string>;
export type ArticleOptions<S extends LogicalSchema, F extends string, K extends string> = {
    fields: readonly Column<S>[];
    filterBy?: readonly Column<S, F & keyof S>[];
    select: readonly Column<S, K & keyof S>[];
    language: string;
};
export type Request<F extends string> = {
    limit?: number;
    where?: [F] extends [never] ? never : Partial<Record<F, string>>;
};
export type Assets = Parameters<AssetEngine<unknown>["bindAssets"]>[0];
export type Output = Parameters<AssetEngine<unknown>["write"]>[0];
export declare function description<S extends LogicalSchema, F extends string, K extends string>(table: Table<S>, options: ArticleOptions<S, F, K>): {
    fields: string[];
    filterBy: string[];
    select: string[];
    language: string;
};
export type Description = ReturnType<typeof description>;
export declare function request<F extends string>(names: string[], { limit, where }?: Request<F>): {
    limit: number;
    filters: [string, string][];
};
export declare function project(row: Document, columns: string[]): Document;
export declare function loadRows({ files }: Assets): () => Promise<Document[]>;
export type SearchInput = {
    addEventListener(type: "focus", listener: () => void): void;
    removeEventListener(type: "focus", listener: () => void): void;
    matches?(selector: string): boolean;
};

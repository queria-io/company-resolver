import type { Description, Document, Output } from "./articles.js";
export declare function documents({ db, rows }: Output, { fields, filterBy, select }: Description): Promise<Document[]>;
export declare function writeRows(out: string, data: Document[]): Promise<void>;
export declare function writeJson(ctx: Output, spec: Description): Promise<void>;

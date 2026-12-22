import type { BuildIndex, PrepareContext } from "./prepare.js";
import { type LogicalSchema, type Table, type Row } from "./logical.js";
import type { Access } from "./access.js";
import { openTables, type Binding } from "./parquet-client.js";
import type { Read, open } from "./planner/reader.js";
export { exact } from "./exact.js";
export { fullText } from "./full-text.js";
export { prefix } from "./prefix.js";
/** Every row of the table, as a search inside parquet(). */
export declare function allRows<S extends LogicalSchema>(table: Table<S>, options?: {
    order?: readonly string[];
}): {
    logical: S;
    prepare: (name: string, { rows }: PrepareContext) => {
        [x: string]: string;
    };
    tables: (name: string) => Record<string, Access>;
    bind: (db: ReturnType<typeof open>, name: string, read: Read) => () => Promise<Row<S>[]>;
};
type Declaration = Binding & BuildIndex & {
    logical?: LogicalSchema;
};
type Bound<I extends Record<string, Declaration>, S extends LogicalSchema> = keyof I extends never ? {
    all(): Promise<Row<S>[]>;
} : {
    [K in keyof I]: ReturnType<I[K]["bind"]>;
};
export declare function parquet<S extends LogicalSchema, I extends Record<string, Declaration> = {}>(table: Table<S>, indexes?: I, 
/** Prefix for file names, so that two tables can use the same search name. */
{ namespace }?: {
    namespace?: string;
}): {
    logical: S;
    indexes: I;
    openTables: typeof openTables;
    features: Binding["features"];
    tables(name: string): Record<string, Access>;
    prepare(name: string, ctx: PrepareContext): Promise<Record<string, string>>;
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read): Bound<I, S>;
};

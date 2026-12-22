export type LogicalColumn = ({
    kind: "integer" | "text" | "bigint" | "date" | "boolean" | "real" | "timestamp";
} | {
    kind: "list";
    element: LogicalColumn;
}) & {
    nullable: boolean;
};
export type LogicalSchema = Record<string, LogicalColumn>;
export declare const integer: () => {
    readonly kind: "integer";
    readonly nullable: false;
};
export declare const text: () => {
    readonly kind: "text";
    readonly nullable: false;
};
export declare const bigint: () => {
    readonly kind: "bigint";
    readonly nullable: false;
};
export declare const boolean: () => {
    readonly kind: "boolean";
    readonly nullable: false;
};
export declare const real: () => {
    readonly kind: "real";
    readonly nullable: false;
};
export declare const date: () => {
    readonly kind: "date";
    readonly nullable: false;
};
export declare const timestamp: () => {
    readonly kind: "timestamp";
    readonly nullable: false;
};
export declare const list: <C extends LogicalColumn>(element: C) => {
    readonly kind: "list";
    readonly element: C;
    readonly nullable: false;
};
export declare const nullable: <C extends LogicalColumn>(column: C) => Omit<C, "nullable"> & {
    nullable: true;
};
type Values = {
    integer: number;
    text: string;
    bigint: bigint;
    boolean: boolean;
    real: number;
    date: Date;
    timestamp: Date;
};
export type Value<C extends LogicalColumn> = (C extends {
    kind: "list";
    element: infer E extends LogicalColumn;
} ? Value<E>[] : C extends {
    kind: keyof Values;
} ? Values[C["kind"]] : never) | (C["nullable"] extends true ? null : never);
export type Row<S extends LogicalSchema> = {
    -readonly [K in keyof S]: Value<S[K]>;
};
export type Column<S extends LogicalSchema, K extends keyof S & string = keyof S & string> = {
    readonly logical: S;
    readonly name: K;
    readonly kind: S[K]["kind"];
};
export declare const schemaKey: unique symbol;
export type Table<S extends LogicalSchema> = {
    readonly [schemaKey]: S;
} & {
    readonly [K in keyof S & string]: Column<S, K>;
};
export type InferRow<T extends {
    [schemaKey]: LogicalSchema;
}> = Row<T[typeof schemaKey]>;
export declare function table<const S extends LogicalSchema>(logical: S): Table<S>;
export declare function columnName(schema: LogicalSchema, column: Column<LogicalSchema>): string;
export {};

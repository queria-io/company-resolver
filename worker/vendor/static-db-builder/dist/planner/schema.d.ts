import type { parquetMetadata } from "hyparquet";
type Fields = ReturnType<typeof parquetMetadata>["schema"];
export type Columns = Record<string, readonly (readonly string[])[]>;
export declare function signature(fields: Fields): string[][];
export declare function validateColumns(fields: Fields, expected: Columns[string] | undefined, name: string): void;
export {};

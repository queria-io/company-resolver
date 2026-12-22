import { type Columns } from "./schema.js";
export type RangeIndex = {
    footer: string;
    groups: {
        min: string;
        max: string;
        offset: number;
        length: number;
    }[];
};
export type RangeRead = (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
export declare function readGroups<T>(index: RangeIndex, keys: readonly string[], path: string, read: RangeRead, expected?: Columns[string], numeric?: boolean): Promise<T[]>;

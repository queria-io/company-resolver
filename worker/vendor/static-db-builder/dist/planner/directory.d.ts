import { type Target } from "../target.js";
import type { RangeRead } from "./ranges.js";
export type Bound = {
    min: string;
    max: string;
};
type Page = {
    first: number;
    bytes: number;
    min?: string;
    max?: string;
};
export type Directory = {
    files: number;
    pages: Page[];
};
export type DirectoryFiles = (path: string) => Promise<ArrayBuffer | null>;
export declare function directoryName(target: Target, name: string, page: number): string;
export declare function directoryPath(target: Target, name: string, page: number): string;
export declare function validate(parts: Bound[], size: number): void;
export declare function directory(info: Directory, target: Target, name: string, size: number, version: string, load?: DirectoryFiles): (range: RangeRead | undefined, key: string) => Promise<number[]>;
export declare function matches({ min, max }: Bound, key: string): boolean;
export {};

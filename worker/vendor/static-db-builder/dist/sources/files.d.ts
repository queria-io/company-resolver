import type { Files, SourcePlugin } from "./source.js";
export declare function legacyFiles(input: Files): SourcePlugin;
type Paths = string | readonly string[];
type LocalInput = Paths | Record<string, Paths>;
type Options = {
    snapshotDir?: string;
};
type CsvOptions = Options & {
    types?: Readonly<Record<string, string>>;
};
export declare const csv: (input: LocalInput, options?: CsvOptions) => SourcePlugin;
export declare const parquet: (input: LocalInput, options?: Options) => SourcePlugin;
export {};

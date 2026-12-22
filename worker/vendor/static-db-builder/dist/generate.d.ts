import type { IndexSetting } from "./config.js";
import * as kinds from "./logical.js";
import type { LogicalSchema } from "./logical.js";
import type { ClientTarget } from "./planner/transport.js";
type Settings = Record<string, Record<string, IndexSetting>>;
/** Settings the reader needs, as [option, column or value]. Build-only settings are left out. */
export declare function textOptions(setting: Extract<IndexSetting, {
    type: "fullText";
}>): {
    columns: {
        document: string | undefined;
        filterBy: string | undefined;
    };
    values: {
        match: "partial";
        maxTerms: number | undefined;
        unfilteredDfLimit: number | undefined;
    } | {
        match?: undefined;
        maxTerms?: undefined;
        unfilteredDfLimit?: undefined;
    };
};
export declare function render(settings: Settings, schemas: Record<string, LogicalSchema>, destination: ClientTarget): string;
/** Column types from a generated file, or null before the first build. */
export declare function readGenerated(path: string): Promise<Record<string, kinds.LogicalSchema> | null>;
/** Write next to the target first, so that switching the index is followed only by a rename. */
export declare function stageGenerated(path: string, code: string): Promise<{
    commit: () => Promise<void>;
    discard: () => Promise<void>;
}>;
export {};

import { type Description, type Output } from "./articles.js";
export declare function writePagefind(ctx: Output, spec: Description, projection?: "grouped"): Promise<{
    mode: string;
    bytes: number;
    limit: number;
    files: number;
    starts?: undefined;
} | {
    mode: string;
    bytes: number;
    limit: number;
    files: number;
    starts: number[];
}>;

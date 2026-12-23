import type { PrepareContext } from "./prepare.js";
import type { Access, Match } from "./access.js";
import type { Read, open } from "./planner/reader.js";
import type { LogicalSchema, Column, Value, Row } from "./logical.js";
type Key<C extends Column<LogicalSchema>> = NonNullable<Value<C["logical"][C["name"]]>>;
export declare function exact<C extends Column<LogicalSchema> & {
    kind: "text" | "integer" | "bigint";
}>(ref: C, options?: {
    order?: readonly string[];
}): ReturnType<typeof keyed<Key<C>, Row<C["logical"]>>> & {
    logical: C["logical"];
};
export declare function exact<Q, R>(key: string, o: Omit<Match<Q, R>, "order"> & {
    rows?: number;
    order?: readonly string[];
}): ReturnType<typeof keyed<Q, R>>;
declare function keyed<Q, R>(key: string, o: Omit<Match<Q, R>, "order"> & {
    rows?: number;
    order?: readonly string[];
}): {
    prepare: (name: string, { rows }: PrepareContext) => {
        [x: string]: string;
    };
    tables: (name: string) => Record<string, Access>;
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream?: Read): (q: Q) => Promise<R[]>;
    lookup(db: ReturnType<typeof open>, name: string, read: Read): (q: Q, value: string) => Promise<R[]>;
};
export {};

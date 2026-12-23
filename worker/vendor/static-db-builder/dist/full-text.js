import { filteredReader } from "./planner/reader.js";
import { text, bigint, real, columnName, } from "./logical.js";
export function bigram(value) {
    const chars = Array.from(value);
    return chars.length < 2 ? chars : [...new Set(chars.slice(1).map((c, i) => chars[i] + c))];
}
export function fullText(key, opts = {}) {
    if (typeof key === "string")
        return termsIndex(key, opts);
    const options = opts;
    const { match = "contains" } = options;
    if (match === "partial")
        return partialText(key, options);
    if (match !== "contains")
        throw Error("fullText match must be contains or partial");
    return containedText(key, options);
}
function typedIndex(column, opts, terms, substring) {
    const { logical, name } = column;
    if (Object.keys(logical).some((k) => k.toLowerCase() === "g"))
        throw Error('Column "g" is reserved by the bigram index');
    const field = opts.filterBy && columnName(logical, opts.filterBy);
    const index = termsIndex(name, {
        document: opts.document && columnName(logical, opts.document),
        filterBy: field,
        projection: Object.keys(logical),
        order: [],
        tokenize: "bigram",
        filterValues: (q) => q.values,
        ...terms,
    }, substring);
    // Null means that no row can match.
    function query(text, { where } = {}) {
        if (!where)
            return { text, values: new Set() };
        const keys = Object.keys(where);
        if (!field || keys.length !== 1 || keys[0] !== field)
            throw Error(field ? "where accepts only " + field : "where requires filterBy");
        const value = where[field];
        if (value == null)
            throw Error("missing where value for " + field);
        const values = new Set((Array.isArray(value) ? value : [value]).map(String));
        return values.size ? { text, values } : null;
    }
    return {
        query,
        index: {
            ...index,
            logical,
            tables(name) {
                const tables = index.tables(name);
                for (const access of Object.values(tables)) {
                    if (access.by === "key")
                        access.logical = access.distinct
                            ? { g: text(), df: bigint(), idf: real() }
                            : { g: text(), ...logical };
                    if (access.by === "key" && access.filterBy)
                        access.blankValues = true;
                }
                return tables;
            },
        },
    };
}
/** Read the term dictionary ahead of a search that may follow. The client keeps it. */
const preloader = (prepare) => async (text) => {
    await prepare({ text, values: new Set() });
};
// A single rare bigram gives a candidate superset. Verify the full substring and filter.
function containedText(column, opts) {
    const { index, query } = typedIndex(column, opts, {
        unfilteredDfLimit: Number.MAX_SAFE_INTEGER,
        maxTerms: Number.MAX_SAFE_INTEGER,
        key: (q) => {
            if (Array.from(q.text).length < 2)
                throw Error("fullText requires at least two characters");
            return q.text;
        },
        accept: (q, row) => row[column.name] != null && String(row[column.name]).includes(q.text),
    }, true);
    return {
        ...index,
        bind(db, name, read, stream = read) {
            const { prepare } = index.operations(db, name, read, stream);
            const search = async (text, options) => {
                const q = query(text, options);
                return q ? (await prepare(q)).execute(false) : [];
            };
            return Object.assign(search, { preload: preloader(prepare) });
        },
    };
}
function partialText(column, opts) {
    const { maxTerms = 8, unfilteredDfLimit = Number.MAX_SAFE_INTEGER } = opts;
    if (opts.unfilteredDfLimit !== undefined && !opts.filterBy)
        throw Error("unfilteredDfLimit requires filterBy");
    const { index, query } = typedIndex(column, opts, { maxTerms, unfilteredDfLimit, key: (q) => q.text, accept: () => true }, false);
    return {
        ...index,
        bind(db, name, read, stream = read) {
            const { prepare } = index.operations(db, name, read, stream);
            const search = async (text, options) => {
                const q = query(text, options);
                if (!q)
                    return { matches: [], queryScore: null };
                const { queryScore, execute } = await prepare(q);
                return { matches: await execute(false), queryScore };
            };
            return Object.assign(search, { preload: preloader(prepare) });
        },
    };
}
function termsIndex(key, opts, substring = false) {
    if (opts.tokenize !== "bigram" ||
        (opts.filterBy !== undefined && !opts.filterBy.trim()) ||
        ![opts.unfilteredDfLimit, opts.maxTerms].every((n) => Number.isSafeInteger(n) && n >= 1))
        throw Error("invalid term options");
    const { filterBy } = opts;
    const namesOf = (name) => ({
        dictionary: name + "_terms",
        postings: name + "_rare",
    });
    return {
        features: filterBy ? { filtered: filteredReader } : {},
        tables(name) {
            const n = namesOf(name);
            return {
                [n.dictionary]: {
                    by: "key",
                    key: "g",
                    rows: opts.rows,
                    distinct: true,
                    keysPerQuery: substring ? 1 : opts.maxTerms,
                    order: [],
                },
                [n.postings]: {
                    by: "key",
                    key: "g",
                    rows: opts.rows,
                    // Rows repeat per term, so size this table from its own rows.
                    keysPerQuery: 1,
                    ...(filterBy && {
                        filterBy,
                        // Split every oversized term by the filter value unless a limit keeps some whole.
                        // A search without where still reads all of its parts.
                        unfiltered: {
                            table: n.dictionary,
                            column: "df",
                            max: opts.unfilteredDfLimit === Number.MAX_SAFE_INTEGER ? 1 : opts.unfilteredDfLimit,
                        },
                    }),
                    order: opts.order,
                },
            };
        },
        async prepare(name, { db, rows, documents }) {
            const { prepareText } = await import("#sdb-text-build");
            const options = { key, id: opts.document, filterBy, projection: opts.projection, documents };
            return prepareText(db, rows, options, namesOf(name));
        },
        bind(db, name, read, stream = read) {
            const { prepare } = this.operations(db, name, read, stream);
            return (async (q, options) => (await prepare(q)).execute(!!options?.includeUnfiltered));
        },
        operations(db, name, read, stream = read) {
            const names = namesOf(name);
            const scoreOf = (chosen) => chosen.length ? chosen.reduce((n, t) => n + t.idf, 0) : null;
            async function terms(q) {
                const entries = await db.getMany(read, names.dictionary, bigram(opts.key(q)));
                let total = 0;
                return entries
                    .map((r) => ({ g: r.g, df: Number(r.df), idf: r.idf }))
                    .sort((a, b) => a.df - b.df || (a.g < b.g ? -1 : a.g > b.g ? 1 : 0))
                    .slice(0, opts.maxTerms)
                    .map((e) => ({
                    ...e,
                    unfiltered: (total += e.df) <= opts.unfilteredDfLimit,
                }));
            }
            async function postings(q, chosen, codes, both) {
                const reads = chosen.flatMap(({ g, unfiltered }) => {
                    if (!unfiltered && !codes.size)
                        return [];
                    return [
                        db
                            .get(stream, names.postings, g, (unfiltered && both) || !codes.size ? undefined : codes)
                            .then((rows) => rows.filter((r) => opts.accept(q, r))),
                    ];
                });
                return (await Promise.all(reads)).flat();
            }
            async function score(q, chosen, both) {
                const codes = opts.filterValues(q);
                const queryScore = scoreOf(chosen);
                const inScope = (row) => !codes.size || !filterBy || codes.has(row[filterBy]);
                // A substring check proves every selected bigram matched. Read only the
                // rarest posting and keep repeated source rows in their original order.
                if (substring) {
                    const filtered = [];
                    const unfiltered = [];
                    for (const { g, ...payload } of await postings(q, chosen.slice(0, 1), codes, both)) {
                        const hit = {
                            row: payload,
                            score: queryScore,
                            matchedTerms: chosen.map((t) => t.g),
                        };
                        if (inScope(hit.row))
                            filtered.push(hit);
                        if (both)
                            unfiltered.push(hit);
                    }
                    return { filtered, unfiltered, queryScore };
                }
                const entries = new Map(chosen.map((t) => [t.g, t]));
                const local = new Map();
                const global = new Map();
                function add(map, id, row, term) {
                    const hit = map.get(id);
                    if (!hit)
                        map.set(id, { row, score: term.idf, matchedTerms: [term.g] });
                    else if (!hit.matchedTerms.includes(term.g)) {
                        hit.score += term.idf;
                        hit.matchedTerms.push(term.g);
                    }
                }
                for (const { g, ...payload } of await postings(q, chosen, codes, both)) {
                    const row = payload;
                    const term = entries.get(g);
                    // Same projected columns across postings. Keep distinct source variants.
                    const id = JSON.stringify(row, (_, v) => (typeof v === "bigint" ? String(v) : v));
                    if (inScope(row))
                        add(local, id, row, term);
                    if (both && term.unfiltered)
                        add(global, id, row, term);
                }
                return { filtered: [...local.values()], unfiltered: [...global.values()], queryScore };
            }
            return {
                async prepare(q) {
                    const chosen = await terms(q);
                    return {
                        queryScore: scoreOf(chosen),
                        async execute(both) {
                            const result = await score(q, chosen, both);
                            return (both ? result : result.filtered);
                        },
                    };
                },
            };
        },
    };
}

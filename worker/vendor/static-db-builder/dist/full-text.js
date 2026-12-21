import { regionReader } from "./planner/reader.js";
import { text, bigint, real, columnName, } from "./logical.js";
export function bigram(value) {
    const chars = Array.from(value);
    return chars.length < 2 ? chars : [...new Set(chars.slice(1).map((c, i) => chars[i] + c))];
}
export function fullText(key, opts) {
    if (typeof key === "string")
        return termsIndex(key, opts);
    return typedText(key, opts);
}
// A single rare bigram gives a candidate superset. Verify the full substring and filter.
function typedText(column, opts) {
    const { logical, name } = column;
    if (Object.keys(logical).some((k) => k.toLowerCase() === "g"))
        throw Error('Column "g" is reserved by the bigram index');
    const field = opts.filterBy.name;
    const index = termsIndex(name, {
        document: columnName(logical, opts.document),
        filterBy: columnName(logical, opts.filterBy),
        projection: Object.keys(logical),
        order: [],
        tokenize: "bigram",
        nationalDfLimit: Number.MAX_SAFE_INTEGER,
        maxTerms: Number.MAX_SAFE_INTEGER,
        key: (q) => {
            if (Array.from(q.text).length < 2)
                throw Error("fullText requires at least two characters");
            return q.text;
        },
        regions: (q) => new Set(q.where ? [String(q.where[field])] : []),
        accept: (q, row) => row[name] != null && String(row[name]).includes(q.text),
    }, true);
    return {
        ...index,
        logical,
        tables(name) {
            const tables = index.tables(name);
            for (const access of Object.values(tables)) {
                if (access.by === "key")
                    access.logical = access.distinct
                        ? { g: text(), df: bigint(), idf: real() }
                        : { g: text(), ...logical };
            }
            return tables;
        },
    };
}
function termsIndex(key, opts, substring = false) {
    if (opts.tokenize !== "bigram" ||
        !opts.filterBy?.trim() ||
        ![opts.nationalDfLimit, opts.maxTerms].every((n) => Number.isSafeInteger(n) && n >= 1))
        throw Error("invalid term options");
    const { filterBy } = opts;
    const namesOf = (name) => ({
        dictionary: name + "_terms",
        postings: name + "_rare",
    });
    return {
        features: { regional: regionReader },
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
                    filterBy,
                    unfiltered: { table: n.dictionary, column: "df", max: opts.nationalDfLimit },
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
            async function terms(q) {
                const entries = await db.getMany(read, names.dictionary, bigram(opts.key(q)));
                let total = 0;
                return entries
                    .map((r) => ({ g: r.g, df: Number(r.df), idf: r.idf }))
                    .sort((a, b) => a.df - b.df || (a.g < b.g ? -1 : a.g > b.g ? 1 : 0))
                    .slice(0, opts.maxTerms)
                    .map((e) => ({
                    ...e,
                    national: (total += e.df) <= opts.nationalDfLimit,
                }));
            }
            async function postings(q, chosen, codes, both) {
                const reads = chosen.flatMap(({ g, national }) => {
                    if (!national && !codes.size)
                        return [];
                    return [
                        db
                            .get(stream, names.postings, g, (national && both) || !codes.size ? undefined : codes)
                            .then((rows) => rows.filter((r) => opts.accept(q, r))),
                    ];
                });
                return (await Promise.all(reads)).flat();
            }
            async function score(q, chosen, both) {
                const codes = opts.regions(q);
                const queryScore = chosen.length ? chosen.reduce((n, t) => n + t.idf, 0) : null;
                const inScope = (row) => !codes.size || codes.has(row[filterBy]);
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
                    if (both && term.national)
                        add(global, id, row, term);
                }
                return { filtered: [...local.values()], unfiltered: [...global.values()], queryScore };
            }
            return {
                async prepare(q) {
                    const chosen = await terms(q);
                    return {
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

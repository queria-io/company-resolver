import { citiesIn, type City } from "../src/forward";
import { coreName, legalForm, nfkc, normalizeAddress } from "../src/normalize";
import type { Query } from "./evaluate";

export type RecordAtDate = {
  source: "current" | "closed" | "history";
  name: string;
  code: string | null;
};

function validNumber(id: string) {
  if (typeof id !== "string" || !/^[1-9][0-9]{12}$/.test(id)) return false;
  const sum = Array.from(id.slice(1)).reduce((n, c, i) => n + Number(c) * (2 - (i % 2)), 0);
  return Number(id[0]) === 9 - (sum % 9);
}

// 参照台帳を点検するため、会社形態以外の明記された法人格も区別する。
// 評価対象の照合器を変えても同じ基準で原票を監査できるよう、略記の対応を固定する。
const forms = new Map([
  ["医", "医療法人"],
  ["医社", "医療法人社団"],
  ["医財", "医療法人財団"],
  ["学", "学校法人"],
  ["福", "社会福祉法人"],
  ["社福", "社会福祉法人"],
  ["一社", "一般社団法人"],
  ["一財", "一般財団法人"],
  ["公財", "公益財団法人"],
]);

function splitName(name: string) {
  const raw = nfkc(name).replace(/\s/g, "");
  const alias = /^\(([^()]+)\)(?=.)/u.exec(raw);
  const full = alias && !legalForm(raw) ? forms.get(alias[1]) : undefined;
  const s = full && alias ? full + raw.slice(alias[0].length) : raw;
  const prefix =
    /^(社会医療法人|医療法人社団|医療法人財団|社会福祉法人|NPO法人|特定非営利活動法人|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人|学校法人)/u.exec(
      s,
    )?.[0];
  return {
    abbreviated: !!full,
    form: prefix ?? legalForm(s),
    core: coreName(s.slice(prefix?.length ?? 0)),
  };
}

export function auditReference(q: Query, records: RecordAtDate[], cities: City[]) {
  if (!validNumber(q.truth)) return ["invalid_number"];
  if (!records.length) return ["absent"];
  const flags: string[] = [];
  const latest = records.filter((r) => r.source !== "history");
  if (!latest.length) flags.push("history_only");
  if (latest.some((r) => r.source === "closed")) flags.push("closed");
  const { form, core, abbreviated } = splitName(q.name);
  if (abbreviated) flags.push("abbreviated_form");
  const address = normalizeAddress(q.address ?? "");
  const codes = new Set(citiesIn(address, cities).map((c) => c.local_government_code));
  const pref = cities.find((c) => address.startsWith(c.prefecture))?.prefecture;
  if (codes.size !== 1) flags.push(codes.size ? "ambiguous_city" : "missing_city");
  const comparisons = records.map((r) => {
    const registered = splitName(r.name);
    const city = cities.find((c) => c.local_government_code === r.code);
    return {
      source: r.source,
      name: !!core && core === registered.core,
      form: form === registered.form,
      location: codes.size ? !!r.code && codes.has(r.code) : !!pref && city?.prefecture === pref,
      known: !!city,
    };
  });
  if (!core) flags.push("missing_core");
  else if (!comparisons.some((c) => c.name)) flags.push("core_mismatch");
  if (!form) flags.push("missing_form");
  const sameName = comparisons.filter((c) => c.name);
  if (form && !(sameName.length ? sameName : comparisons).some((c) => c.form))
    flags.push("form_mismatch");
  if (codes.size || pref) {
    if (!comparisons.some((c) => c.known)) flags.push("unknown_registered_city");
    else if (!comparisons.some((c) => c.location))
      flags.push(codes.size ? "city_mismatch" : "prefecture_mismatch");
    // 過去の所在地と別の時点の商号を組み合わせない。
    const pairs = comparisons.filter((c) => c.name && c.form && c.location);
    if (pairs.length && pairs.every((c) => c.source === "history")) flags.push("historical_pair");
    if (
      !pairs.length &&
      comparisons.some((c) => c.name && c.form) &&
      comparisons.some((c) => c.location)
    )
      flags.push("split_history");
  }
  return flags;
}

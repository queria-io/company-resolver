import { z } from "zod";
import { normalizeAddress, nfkc } from "./normalize";
import type { Answer, Input } from "./forward";
import { HOUJIN_ATTRIBUTION } from "./attribution";

const siteKey = z.object({
  service_code: z.string().regex(/^\d{2,3}$/),
  establishment_number: z.string().regex(/^[0-9]{2}[0-9A-Z][0-9]{7}$/),
});

export const siteInput = siteKey.extend({
  as_of: z.iso.date(),
  name: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(200),
});

export const observation = siteKey.extend({
  observed_on: z.iso.date().refine((day) => /-(03-31|06-30|09-30|12-31)$/.test(day)),
  name: z.string().nullable(),
  address: z.string().nullable(),
  legal_entity_number: z.string().nullable(),
  corporate_name: z.string().nullable(),
  source_url: z.url().startsWith("https://"),
  source_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const osakaObservation = observation.extend({
  service_code: z.string().regex(/^\d{3}$/),
  establishment_number: z.string().regex(/^27[0-9A-Z]\d{7}$/),
  observed_on: z.literal("2026-03-01"),
  source_sha256: z.literal("94ec56a48c08d7649014ed4ba9228553e0430cc79580b863e70633eaaadf386c"),
  source_url: z.url().startsWith("https://data.bodik.jp/"),
});
export const osakaAttribution =
  "大阪府 介護サービス事業所一覧（https://data.bodik.jp/dataset/270008_care_service）を Queria が加工して作成（https://creativecommons.org/licenses/by/4.0/）";
export const municipalRecord = observation.extend({
  observed_on: z.iso.date(),
  published_on: z.iso.date(),
  attribution: z.string().min(1),
  precision: z.enum(["month", "day"]),
  owner_basis: z.enum(["unique_name", "reported_number", "same_city"]),
});
export const noticeRecord = siteKey.extend({
  action: z.enum(["designated", "closed", "suspended", "resumed"]),
  effective_on: z.iso.date(),
  published_on: z.iso.date(),
  attribution: z.string().min(1),
  source_url: z.url().startsWith("https://"),
  source_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type Notice = z.infer<typeof noticeRecord>;
export type Municipal = Observation &
  Partial<
    Pick<
      z.infer<typeof municipalRecord>,
      "published_on" | "attribution" | "precision" | "owner_basis"
    >
  >;

export type SiteInput = z.infer<typeof siteInput>;
export type Observation = z.infer<typeof observation>;

const valid = (id: string | null) => {
  if (!id || !/^[1-9][0-9]{12}$/.test(id)) return false;
  const sum = Array.from(id.slice(1)).reduce((s, digit, i) => s + Number(digit) * (2 - (i % 2)), 0);
  return Number(id[0]) === 9 - (sum % 9);
};

const normalizeName = (s: string) => nfkc(s).replace(/\s/g, "");
const key = (r: Pick<SiteInput, "service_code" | "establishment_number">) =>
  r.service_code + "/" + r.establishment_number;

// 公表日の翌期末を超えて古い関係を使わない。運営の終了日とは異なる。
function nextCheck(day: string) {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month + 6, 0)).toISOString().slice(0, 10);
}

const singleId = (rows: Observation[]) => {
  const ids = new Set(rows.map((r) => r.legal_entity_number));
  return ids.size === 1 && valid(rows[0].legal_entity_number) ? rows[0].legal_entity_number : null;
};

export function operatorIndex(
  rows: Iterable<Observation>,
  calendar: Record<string, string[]> = {},
  municipal: Municipal[] = [],
  notices: Notice[] = [],
) {
  const periods = new Map<string, Set<string>>();
  for (const [code, days] of Object.entries(calendar)) periods.set(code, new Set(days));
  const groups = new Map<string, Observation[]>();
  for (const row of rows) {
    const dates = periods.get(row.service_code) ?? new Set<string>();
    dates.add(row.observed_on);
    periods.set(row.service_code, dates);
    const id = key(row) + "/" + row.observed_on;
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  const changes = new Map<string, Notice[]>();
  for (const notice of notices) {
    const list = changes.get(key(notice)) ?? [];
    list.push(notice);
    changes.set(key(notice), list);
  }
  const local = new Map<string, Municipal[]>();
  for (const row of municipal) {
    const list = local.get(key(row)) ?? [];
    list.push(row);
    local.set(key(row), list);
  }
  const primary = (q: SiteInput, dates: string[]) => {
    const day = dates[0];
    if (!day) return { reason: "no_snapshot" as const };
    const evidence = { observed_on: day, next_check_on: nextCheck(day) };
    if (q.as_of > evidence.next_check_on) return { ...evidence, reason: "stale" as const };
    const at = (date: string) => groups.get(key(q) + "/" + date) ?? [];
    const current = at(day);
    if (!current.length) return { ...evidence, reason: "missing_site" as const };
    const id = singleId(current);
    if (!id)
      return {
        ...evidence,
        reason: current.length > 1 ? ("unresolved_rows" as const) : ("invalid_number" as const),
      };
    // 同じ行で事業所名か所在地を裏付ける。番号の再利用を名前と住所の両方が違うときに疑う。
    const row = current.find(
      (r) =>
        (r.name && normalizeName(r.name) === normalizeName(q.name)) ||
        (r.address &&
          normalizeAddress(q.address) &&
          normalizeAddress(r.address) === normalizeAddress(q.address)),
    );
    if (!row) return { ...evidence, reason: "identity_conflict" as const };
    const observed_dates = [day];
    for (const date of dates.slice(1)) {
      if (nextCheck(date) !== observed_dates.at(-1) || singleId(at(date)) !== id) break;
      observed_dates.push(date);
    }
    return {
      ...evidence,
      observed_dates,
      reason: day === q.as_of ? ("observed" as const) : ("prior" as const),
      legal_entity_number: id,
      corporate_name: row.corporate_name,
      source_url: row.source_url,
      source_sha256: row.source_sha256,
    };
  };
  const resolve = (q: SiteInput) => {
    const dates = [...(periods.get(q.service_code) ?? [])]
      .filter((d) => d <= q.as_of)
      .sort()
      .reverse();
    const direct = primary(q, dates);
    if (
      direct.reason !== "missing_site" &&
      direct.reason !== "invalid_number" &&
      direct.reason !== "no_snapshot"
    )
      return direct;
    // 43 は2026年9月に公表が始まった。任意の未定義コードへは展開しない。
    if (!dates.length && (q.service_code !== "43" || q.as_of < "2026-09-30")) return direct;
    const codes = [...periods.keys()].filter((code) => code.length === q.service_code.length);
    const day =
      dates[0] ??
      codes
        .flatMap((code) => [...periods.get(code)!])
        .filter((d) => d <= q.as_of)
        .sort()
        .at(-1);
    if (!day || q.as_of > nextCheck(day)) return direct;
    const peers = codes
      .filter((code) => code !== q.service_code)
      .sort()
      .flatMap((code) => groups.get(code + "/" + q.establishment_number + "/" + day) ?? []);
    const peerId = singleId(peers);
    if (direct.reason === "missing_site") {
      const eligible = (local.get(key(q)) ?? []).filter(
        (r) =>
          r.observed_on > day &&
          r.observed_on <= q.as_of &&
          (r.published_on ?? "2026-03-30") <= q.as_of,
      );
      const latest = eligible
        .map((r) => r.observed_on)
        .sort()
        .at(-1);
      const rows = eligible.filter((r) => r.observed_on === latest);
      const id = singleId(rows);
      if (rows.length && (!id || (peers.length && id !== peerId))) return direct;
      const row = rows.find((r) => r.name && normalizeName(r.name) === normalizeName(q.name));
      if (rows.length && !row) return direct;
      if (id && row)
        return {
          reason: "municipal" as const,
          observed_on: row.observed_on,
          next_check_on: nextCheck(day),
          legal_entity_number: id,
          corporate_name: row.corporate_name,
          source_url: row.source_url,
          source_sha256: row.source_sha256,
          owner_basis: row.owner_basis,
          published_on: row.published_on,
          precision: row.precision,
          credit: row.attribution ?? osakaAttribution,
        };
    }
    if (!peerId) return direct;
    const peer = peers.find(
      (r) =>
        (r.name && normalizeName(r.name) === normalizeName(q.name)) ||
        (r.address &&
          normalizeAddress(q.address) &&
          normalizeAddress(r.address) === normalizeAddress(q.address)),
    );
    if (!peer) return direct;
    return {
      reason: "related_service" as const,
      supporting_service_code: peer.service_code,
      observed_on: day,
      next_check_on: nextCheck(day),
      legal_entity_number: peerId,
      corporate_name: peer.corporate_name,
      source_url: peer.source_url,
      source_sha256: peer.source_sha256,
    };
  };
  return (q: SiteInput) => {
    const candidate = resolve(q);
    const visible = (changes.get(key(q)) ?? [])
      .filter((n) => n.effective_on <= q.as_of && n.published_on <= q.as_of)
      .sort(
        (a, b) =>
          b.effective_on.localeCompare(a.effective_on) ||
          b.published_on.localeCompare(a.published_on) ||
          a.source_sha256.localeCompare(b.source_sha256),
      );
    const latest = visible[0];
    if (!latest) return candidate;
    const versions = visible.filter((n) => n.effective_on === latest.effective_on);
    const action = versions.some((n) => n.action !== latest.action)
      ? ("conflict" as const)
      : latest.action;
    // 再開や指定は法人の同一性を保証しない。新たな公表行を待つ。
    if (
      (action === "designated" || action === "resumed") &&
      "legal_entity_number" in candidate &&
      candidate.legal_entity_number &&
      candidate.observed_on &&
      candidate.observed_on >= latest.effective_on
    )
      return candidate;
    return {
      reason: "notice_review" as const,
      notice_action: action,
      effective_on: latest.effective_on,
      published_on: latest.published_on,
      source_url: latest.source_url,
      source_sha256: latest.source_sha256,
      credit: [...new Set(versions.map((n) => n.attribution))].join(" / "),
    };
  };
}

export type OperatorIndex = ReturnType<typeof operatorIndex>;

// 事業所の用途では商号検索の matched を運営主体の確定と混同しない。
export async function matchSite(
  q: SiteInput,
  lookup: OperatorIndex,
  byName: (input: Input) => Promise<Answer>,
) {
  const { credit, ...relation } = { credit: undefined as string | undefined, ...lookup(q) };
  const names = await byName({ name: q.name, address: q.address, address_kind: "site", limit: 5 });
  const ids = names.results.map((r) => r.legal_entity_number);
  const operator = "legal_entity_number" in relation ? relation.legal_entity_number : null;
  const conflict = !!operator && names.status === "matched" && ids[0] !== operator;
  const candidates = operator
    ? [operator, ...ids.filter((id) => id !== operator)].slice(0, 5)
    : ids;
  return {
    status: candidates.length ? "candidates" : "not_found",
    candidates,
    relation,
    conflict,
    name_search: names,
    attribution: [
      operatorAttribution(q.service_code),
      HOUJIN_ATTRIBUTION,
      ...(credit ? [credit] : []),
    ],
  };
}

export const operatorAttribution = (code: string) =>
  code.length === 2
    ? "障害福祉サービス等情報公表システム（https://www.wam.go.jp/content/wamnet/pcpub/top/sfkopendata/）をもとに Queria が加工して作成（PDL 1.0）"
    : "厚生労働省 介護サービス情報公表システム（https://www.mhlw.go.jp/stf/kaigo-kouhyou_opendata.html）から抽出し Queria が加工して作成（https://creativecommons.org/licenses/by/4.0/）";

import { z } from "zod";
import { assetFiles, type Files, type IndexEnv } from "./assets";
import { ApiError } from "./api/errors";
import {
  osakaObservation,
  municipalRecord,
  noticeRecord,
  type Notice,
  type Municipal,
  observation,
  operatorIndex,
  type Observation,
  type SiteInput,
} from "./site-operator";

const schema = z.object({
  version: z.string().regex(/^[0-9a-f]{64}$/),
  credits: z.array(z.string()).optional(),
  dates: z.record(z.string(), z.array(z.iso.date())),
});
type Calendar = z.infer<typeof schema>;
const unavailable = () =>
  new ApiError("operator_unavailable", "The establishment ledger is unavailable", 503);
async function read(files: Files, path: string) {
  const data = await files(path);
  if (!data) throw unavailable();
  return JSON.parse(new TextDecoder().decode(data));
}
export async function operatorCalendar(env: IndexEnv) {
  if (!env.ASSETS) throw unavailable();
  try {
    return schema.parse(await read(assetFiles(env.ASSETS), "operators/manifest.json"));
  } catch {
    throw unavailable();
  }
}

// カレンダーはサービス全体から作る。検索した番号の最終掲載日で代用しない。
export async function readOperators(files: Files, calendar: Calendar, inputs: SiteInput[]) {
  const keys = new Map<number, Set<string>>();
  for (const q of inputs) {
    const bucket = Number(q.establishment_number.slice(-7)) % 4096;
    const set = keys.get(bucket) ?? new Set<string>();
    set.add(q.establishment_number);
    keys.set(bucket, set);
  }
  const rows: Observation[] = [];
  const municipal: Municipal[] = [];
  const notices: Notice[] = [];
  try {
    await Promise.all(
      [...keys].map(async ([bucket, set]) => {
        const data = await read(files, "operators/" + calendar.version + "/" + bucket + ".json");
        if (!data || typeof data !== "object" || Array.isArray(data)) throw unavailable();
        for (const key of Object.keys(data)) {
          const [code, establishment_number] = key.split("/");
          if (!set.has(establishment_number)) continue;
          const service_code = code.replace(/^(osaka|municipal|notice):/, "");
          for (const row of data[key] ?? []) {
            if (code.startsWith("notice:")) {
              notices.push(noticeRecord.parse({ ...row, service_code, establishment_number }));
              continue;
            }
            if (code.startsWith("municipal:")) {
              municipal.push(municipalRecord.parse({ ...row, service_code, establishment_number }));
              continue;
            }
            if (code.startsWith("osaka:")) {
              municipal.push(
                osakaObservation.parse({ ...row, service_code, establishment_number }),
              );
              continue;
            }
            const parsed = observation.parse({ ...row, service_code, establishment_number });
            if (!calendar.dates[service_code]?.includes(parsed.observed_on)) throw unavailable();
            rows.push(parsed);
          }
        }
      }),
    );
  } catch {
    throw unavailable();
  }
  return operatorIndex(rows, calendar.dates, municipal, notices);
}
export async function siteLookup(env: IndexEnv, calendar: Calendar, inputs: SiteInput[]) {
  if (!env.ASSETS) throw unavailable();
  return readOperators(assetFiles(env.ASSETS), calendar, inputs);
}

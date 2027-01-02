import type { Query, Result } from "./evaluate";

// 同一法人を水増ししない。旧商号など一社に複数行ある評価は従来の run.ts で別に測る。
export function validateSample(rows: Query[]): void {
  const ids = new Set<string>();
  for (const row of rows) {
    if (
      !row ||
      typeof row.truth !== "string" ||
      !/^[0-9]{13}$/.test(row.truth) ||
      ids.has(row.truth) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      typeof row.address !== "string" ||
      !row.address.trim()
    ) {
      throw new Error("Expected a unique 13-digit truth, name and address per company");
    }
    ids.add(row.truth);
  }
  if (!ids.size) throw new Error("Empty evaluation sample");
}

export function acceptance({
  n,
  matched,
  matchedCorrect,
}: Pick<Result, "n" | "matched" | "matchedCorrect">) {
  if (
    ![n, matched, matchedCorrect].every(Number.isSafeInteger) ||
    n <= 0 ||
    matched < 0 ||
    matched > n ||
    matchedCorrect < 0 ||
    matchedCorrect > matched
  ) {
    throw new Error("Invalid counts");
  }
  const failures: string[] = [];
  if (matched < 3000) failures.push("sample");
  if (matched * 10 < n * 7) failures.push("coverage");
  if (!matched || matchedCorrect * 1000 < matched * 999) failures.push("precision");
  return {
    incorrect: matched - matchedCorrect,
    review: n - matched,
    precision: matched ? matchedCorrect / matched : null,
    coverage: matched / n,
    failures,
  };
}

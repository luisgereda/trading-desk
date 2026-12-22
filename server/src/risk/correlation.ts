import type { Bar } from "../technical/indicators.js";

/** Pearson correlation of two equally long series; null when it is undefined. */
export function pearson(a: readonly number[], b: readonly number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 2) return null;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i]!;
    sumB += b[i]!;
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varA === 0 || varB === 0) return null;
  return cov / Math.sqrt(varA * varB);
}

/** Daily returns by date: the close over the previous close, minus one. */
function returnsByDate(bars: readonly Bar[]): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 1; i < bars.length; i++) {
    const previous = bars[i - 1]!.c;
    if (previous > 0) out.set(bars[i]!.t.slice(0, 10), bars[i]!.c / previous - 1);
  }
  return out;
}

/**
 * Correlation of two stocks' daily returns over the days both traded, using the
 * most recent `lookback` of them. Null with fewer than `minDays` shared days.
 */
export function returnCorrelation(
  a: readonly Bar[],
  b: readonly Bar[],
  lookback = 90,
  minDays = 30,
): number | null {
  const returnsA = returnsByDate(a);
  const returnsB = returnsByDate(b);
  const shared = [...returnsA.keys()].filter((date) => returnsB.has(date)).sort().slice(-lookback);
  if (shared.length < minDays) return null;
  return pearson(
    shared.map((date) => returnsA.get(date)!),
    shared.map((date) => returnsB.get(date)!),
  );
}

/** Mean of close times volume over the last `days` bars, in dollars. */
export function averageDollarVolume(bars: readonly Bar[], days = 20): number | null {
  const recent = bars.slice(-days);
  if (recent.length < days) return null;
  return recent.reduce((sum, bar) => sum + bar.c * bar.v, 0) / recent.length;
}

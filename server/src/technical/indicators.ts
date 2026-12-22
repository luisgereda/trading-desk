/**
 * Technical indicators as plain arithmetic. No model is involved anywhere in this
 * file: the same bars always give the same numbers.
 *
 * Every function returns null when there are too few values to compute it.
 */

/** One daily bar, in Alpaca's field names. */
export interface Bar {
  /** Start of the bar, ISO 8601. */
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** Simple moving average of the last `period` values. */
export function sma(values: readonly number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  return mean(values.slice(-period));
}

/** The simple moving average at every position; null until `period` values exist. */
export function smaSeries(values: readonly number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
    if (i >= period) sum -= values[i - period]!;
    out.push(period > 0 && i >= period - 1 ? sum / period : null);
  }
  return out;
}

/**
 * Exponential moving average, seeded with the simple average of the first
 * `period` values. The result starts at index `period - 1` of the input.
 */
export function emaSeries(values: readonly number[], period: number): number[] {
  if (period <= 0 || values.length < period) return [];
  const k = 2 / (period + 1);
  const out = [mean(values.slice(0, period))];
  for (let i = period; i < values.length; i++) {
    out.push(values[i]! * k + out[out.length - 1]! * (1 - k));
  }
  return out;
}

export function ema(values: readonly number[], period: number): number | null {
  return emaSeries(values, period).at(-1) ?? null;
}

/** Relative Strength Index with Wilder's smoothing. */
export function rsi(closes: readonly number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i]! - closes[i - 1]!;
    if (change > 0) avgGain += change;
    else avgLoss -= change;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

export interface Macd {
  line: number;
  signal: number;
  histogram: number;
  /** The histogram one bar earlier, to see a cross of zero. */
  histogramPrev: number | null;
}

/** MACD line (fast EMA minus slow EMA), its signal EMA, and their difference. */
export function macd(
  closes: readonly number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): Macd | null {
  if (closes.length < slow + signalPeriod - 1) return null;
  const fastSeries = emaSeries(closes, fast);
  const slowSeries = emaSeries(closes, slow);
  // Both series end at the last close; align them from the end.
  const offset = fastSeries.length - slowSeries.length;
  const line = slowSeries.map((slowValue, i) => fastSeries[i + offset]! - slowValue);
  const signalSeries = emaSeries(line, signalPeriod);
  const lastSignal = signalSeries.at(-1);
  const lastLine = line.at(-1);
  if (lastSignal === undefined || lastLine === undefined) return null;
  const prevSignal = signalSeries.at(-2);
  const prevLine = line.at(-2);
  return {
    line: lastLine,
    signal: lastSignal,
    histogram: lastLine - lastSignal,
    histogramPrev:
      prevSignal !== undefined && prevLine !== undefined ? prevLine - prevSignal : null,
  };
}

/** Average True Range with Wilder's smoothing. */
export function atr(bars: readonly Bar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const ranges: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i]!;
    const prevClose = bars[i - 1]!.c;
    ranges.push(
      Math.max(bar.h - bar.l, Math.abs(bar.h - prevClose), Math.abs(bar.l - prevClose)),
    );
  }
  let value = mean(ranges.slice(0, period));
  for (let i = period; i < ranges.length; i++) {
    value = (value * (period - 1) + ranges[i]!) / period;
  }
  return value;
}

/** The last bar's volume over the average of the `lookback` bars before it. */
export function volumeRatio(bars: readonly Bar[], lookback = 20): number | null {
  if (bars.length < lookback + 1) return null;
  const average = mean(bars.slice(-lookback - 1, -1).map((bar) => bar.v));
  return average === 0 ? null : bars.at(-1)!.v / average;
}

export interface Levels {
  /** Swing lows below the last close, nearest first. */
  support: number[];
  /** Swing highs above the last close, nearest first. */
  resistance: number[];
}

/**
 * Support and resistance from swing points: a bar whose low (high) is the lowest
 * (highest) of the `window` bars on each side. Levels within 1% of a nearer one
 * are dropped, and at most three are kept per side.
 */
export function swingLevels(bars: readonly Bar[], window = 3, lookback = 120): Levels {
  const recent = bars.slice(-lookback);
  const last = recent.at(-1);
  if (!last) return { support: [], resistance: [] };
  const lows: number[] = [];
  const highs: number[] = [];
  for (let i = window; i < recent.length - window; i++) {
    const around = recent.slice(i - window, i + window + 1);
    const bar = recent[i]!;
    if (around.every((other) => bar.l <= other.l)) lows.push(bar.l);
    if (around.every((other) => bar.h >= other.h)) highs.push(bar.h);
  }
  const nearest = (levels: number[]): number[] => {
    const kept: number[] = [];
    for (const level of levels.sort(
      (a, b) => Math.abs(a - last.c) - Math.abs(b - last.c),
    )) {
      if (kept.every((other) => Math.abs(level - other) / other > 0.01)) kept.push(level);
      if (kept.length === 3) break;
    }
    return kept;
  };
  return {
    support: nearest(lows.filter((level) => level < last.c)),
    resistance: nearest(highs.filter((level) => level > last.c)),
  };
}

/** Percent change of the last close against the close `barsBack` bars earlier. */
export function changePct(closes: readonly number[], barsBack: number): number | null {
  const last = closes.at(-1);
  const earlier = closes.at(-1 - barsBack);
  if (last === undefined || earlier === undefined || earlier === 0) return null;
  return ((last - earlier) / earlier) * 100;
}

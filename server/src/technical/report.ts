import {
  atr,
  changePct,
  macd,
  rsi,
  sma,
  swingLevels,
  volumeRatio,
  type Bar,
} from "./indicators.js";

const round = (value: number | null, digits = 2): number | null =>
  value === null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));

const pctFrom = (price: number, level: number | null): number | null =>
  level === null || level === 0 ? null : ((price - level) / level) * 100;

export interface TechnicalReport {
  symbol: string;
  /** Date of the last completed daily bar the indicators use. */
  as_of: string;
  bars_used: number;
  close: number;
  change_pct: { d1: number | null; d5: number | null; d20: number | null };
  trend: {
    sma20: number | null;
    sma50: number | null;
    sma200: number | null;
    close_vs_sma50_pct: number | null;
    close_vs_sma200_pct: number | null;
  };
  momentum: {
    rsi14: number | null;
    macd: { line: number; signal: number; histogram: number } | null;
  };
  volatility: { atr14: number | null; atr_pct_of_close: number | null };
  volume: { last: number; ratio_to_20d_avg: number | null };
  levels: {
    support: number[];
    resistance: number[];
    high_52w: number;
    low_52w: number;
  };
  /** The same numbers as plain statements, worked out by fixed rules. */
  read: string[];
}

/**
 * Builds the report from completed daily bars, oldest first. The caller drops
 * today's bar while the market is open, so a half-finished session never moves
 * an indicator.
 */
export function technicalReport(symbol: string, bars: readonly Bar[]): TechnicalReport {
  const last = bars.at(-1);
  if (!last) throw new Error("no bars");
  const closes = bars.map((bar) => bar.c);
  const year = bars.slice(-252);

  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const sma200 = sma(closes, 200);
  const rsi14 = rsi(closes);
  const macdNow = macd(closes);
  const atr14 = atr(bars);
  const ratio = volumeRatio(bars);
  const levels = swingLevels(bars);

  const read: string[] = [];
  if (sma50 !== null && sma200 !== null) {
    if (last.c > sma50 && sma50 > sma200) {
      read.push("Uptrend: close above the 50-day average, which is above the 200-day.");
    } else if (last.c < sma50 && sma50 < sma200) {
      read.push("Downtrend: close below the 50-day average, which is below the 200-day.");
    } else {
      read.push("Mixed trend: close and the 50- and 200-day averages are not lined up.");
    }
  } else {
    read.push("Too little history for the 200-day average; the trend read is incomplete.");
  }
  if (rsi14 !== null) {
    if (rsi14 >= 70) read.push(`RSI ${rsi14.toFixed(0)}: overbought.`);
    else if (rsi14 <= 30) read.push(`RSI ${rsi14.toFixed(0)}: oversold.`);
    else read.push(`RSI ${rsi14.toFixed(0)}: neutral.`);
  }
  if (macdNow) {
    const { histogram, histogramPrev } = macdNow;
    if (histogramPrev !== null && histogramPrev <= 0 && histogram > 0) {
      read.push("MACD crossed above its signal line on the last bar.");
    } else if (histogramPrev !== null && histogramPrev >= 0 && histogram < 0) {
      read.push("MACD crossed below its signal line on the last bar.");
    } else {
      read.push(`MACD is ${histogram > 0 ? "above" : "below"} its signal line.`);
    }
  }
  if (ratio !== null && ratio >= 2) {
    read.push(`Volume spike: ${ratio.toFixed(1)} times the 20-day average.`);
  }
  const support = levels.support[0];
  const resistance = levels.resistance[0];
  if (support !== undefined) {
    read.push(`Nearest support ${support.toFixed(2)}, ${Math.abs(pctFrom(last.c, support)!).toFixed(1)}% below.`);
  }
  if (resistance !== undefined) {
    read.push(`Nearest resistance ${resistance.toFixed(2)}, ${Math.abs(pctFrom(last.c, resistance)!).toFixed(1)}% above.`);
  }

  return {
    symbol,
    as_of: last.t.slice(0, 10),
    bars_used: bars.length,
    close: last.c,
    change_pct: {
      d1: round(changePct(closes, 1)),
      d5: round(changePct(closes, 5)),
      d20: round(changePct(closes, 20)),
    },
    trend: {
      sma20: round(sma20),
      sma50: round(sma50),
      sma200: round(sma200),
      close_vs_sma50_pct: round(pctFrom(last.c, sma50)),
      close_vs_sma200_pct: round(pctFrom(last.c, sma200)),
    },
    momentum: {
      rsi14: round(rsi14, 1),
      macd: macdNow
        ? {
            line: round(macdNow.line, 3)!,
            signal: round(macdNow.signal, 3)!,
            histogram: round(macdNow.histogram, 3)!,
          }
        : null,
    },
    volatility: {
      atr14: round(atr14),
      atr_pct_of_close: round(atr14 === null ? null : (atr14 / last.c) * 100),
    },
    volume: { last: last.v, ratio_to_20d_avg: round(ratio) },
    levels: {
      support: levels.support.map((level) => round(level)!),
      resistance: levels.resistance.map((level) => round(level)!),
      high_52w: round(Math.max(...year.map((bar) => bar.h)))!,
      low_52w: round(Math.min(...year.map((bar) => bar.l)))!,
    },
    read,
  };
}

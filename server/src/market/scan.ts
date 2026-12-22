import { RISK, type RiskConfig } from "../risk/config.js";
import { atr, changePct, rsi, sma, type Bar } from "../technical/indicators.js";
import type { Listing } from "./universe.js";

/**
 * The market scan: plain arithmetic on completed daily bars, no model.
 *
 * It answers two questions. How is the market: the index funds, the sectors, and
 * how many stocks are in an uptrend. And which stocks are strongest: each stock
 * gets a score from its trend and its strength against the S&P 500.
 *
 * The score ranks candidates for research. It is a momentum screen, not a forecast.
 */

/** Bars needed for a 200-day average. A stock listed more recently is skipped. */
const MIN_BARS = 200;
/** Trading days in about three months, one month, and a year. */
const QUARTER = 60;
const MONTH = 20;
const YEAR = 252;

export type Setup =
  | "near highs"
  | "pullback in uptrend"
  | "uptrend"
  | "recovering"
  | "mixed"
  | "downtrend";

export interface Changes {
  d1: number | null;
  d5: number | null;
  d20: number | null;
  d60: number | null;
}

export interface StockRead {
  symbol: string;
  name: string;
  region: Listing["region"];
  country?: string;
  setup: Setup;
  /** 0 to 100, higher is stronger. See `SCAN_METHOD`. */
  score: number;
  close: number;
  change_pct: Changes;
  /** The stock's 60-day change minus its market index's (`index`), in percentage points. */
  vs_index_60d: number | null;
  /** The index the stock is measured against: the S&P 500, or the STOXX Europe 600. */
  index: string | null;
  rsi14: number | null;
  vs_sma50_pct: number;
  vs_sma200_pct: number;
  from_52w_high_pct: number;
  /** A typical day's range as a percentage of the price. */
  atr_pct: number | null;
  /** The average day's trading value over 20 days, in millions of `currency`. */
  avg_daily_value_m: number;
  /** The currency of `close` and `avg_daily_value_m`: USD for a US listing. */
  currency: string;
  /**
   * For a European home listing: the US listing the paper broker can trade, or
   * null when there is none and the stock is for analysis only.
   */
  trade_as?: string | null;
  /** Things to check before buying: overbought, extended, volatile, a big one-day move. */
  flags: string[];
  /** The move so far today, when the market is open and the scan was given it. */
  today_pct?: number;
}

export interface FundRead {
  symbol: string;
  name: string;
  close: number;
  change_pct: Changes;
  vs_sma50_pct: number | null;
  vs_sma200_pct: number | null;
  trend: "up" | "down" | "mixed";
}

export interface Breadth {
  stocks: number;
  above_sma50_pct: number;
  above_sma200_pct: number;
  up_over_20d_pct: number;
  within_3pct_of_52w_high: number;
  within_3pct_of_52w_low: number;
}

export interface ScanResult {
  /** The date of the last completed bar the scan used. */
  as_of: string;
  market: {
    regime: "favourable" | "mixed" | "poor";
    read: string[];
    benchmarks: FundRead[];
  };
  /** Sector funds, strongest first by 20-day change. */
  sectors: FundRead[];
  breadth: { all: Breadth; us: Breadth | null; europe: Breadth | null };
  /** The strongest stocks that are in an uptrend and pass the desk's price and liquidity rules. */
  candidates: StockRead[];
  /** Stocks in the account, with the same figures, whatever their trend. */
  held: StockRead[];
  universe: {
    listed: number;
    scanned: number;
    in_an_uptrend: number;
    skipped: { symbol: string; reason: string }[];
  };
  method: string;
}

export const SCAN_METHOD =
  "Score 0-100 from completed daily bars: 35% the 60-day change against the market's index (the S&P 500 for US " +
  "stocks, the STOXX Europe 600 for European home listings, each in its own currency), 20% the 20-day change, " +
  "30% trend (price above the 50-day average, 50-day above 200-day, price above 200-day), 15% closeness to the " +
  "52-week high; minus 10 when RSI is 75 or more. The first two and the last are ranks within the list scanned, " +
  "US and European lists ranked separately. " +
  "Candidates are stocks with at least two of the three trend conditions; US listings must also pass the desk's " +
  "minimum price and liquidity. This is a momentum screen over a fixed list of large companies. It finds stocks to research; it " +
  "does not predict returns, and it knows nothing about valuation, news or earnings dates.";

const round = (value: number, digits = 2): number => Number(value.toFixed(digits));
const roundOrNull = (value: number | null, digits = 2): number | null =>
  value === null ? null : round(value, digits);
const pctOver = (value: number, base: number): number => (value / base - 1) * 100;

function changes(closes: readonly number[]): Changes {
  return {
    d1: roundOrNull(changePct(closes, 1)),
    d5: roundOrNull(changePct(closes, 5)),
    d20: roundOrNull(changePct(closes, MONTH)),
    d60: roundOrNull(changePct(closes, QUARTER)),
  };
}

/** A fund's trend and changes. Null when it has no bars. */
export function readFund(symbol: string, name: string, bars: readonly Bar[]): FundRead | null {
  const closes = bars.map((bar) => bar.c);
  const close = closes.at(-1);
  if (close === undefined) return null;
  const sma50 = sma(closes, 50);
  const sma200 = sma(closes, 200);
  const above50 = sma50 !== null && close > sma50;
  const above200 = sma200 !== null && close > sma200;
  const below50 = sma50 !== null && close < sma50;
  const below200 = sma200 !== null && close < sma200;
  return {
    symbol,
    name,
    close: round(close),
    change_pct: changes(closes),
    vs_sma50_pct: sma50 === null ? null : round(pctOver(close, sma50)),
    vs_sma200_pct: sma200 === null ? null : round(pctOver(close, sma200)),
    trend: above50 && above200 ? "up" : below50 && below200 ? "down" : "mixed",
  };
}

interface Measured {
  listing: Listing;
  close: number;
  change: Changes;
  ret20: number;
  ret60: number;
  sma50: number;
  sma200: number;
  rsi14: number | null;
  atrPct: number | null;
  fromHigh: number;
  fromLow: number;
  avgDollarVolume: number;
  trendPoints: number;
  setup: Setup;
}

/** One stock's raw figures, or why it cannot be scanned. */
function measure(listing: Listing, bars: readonly Bar[]): Measured | string {
  if (bars.length === 0) return "no daily bars from the data provider";
  if (bars.length < MIN_BARS) return `only ${bars.length} daily bars, 200 needed`;
  const closes = bars.map((bar) => bar.c);
  const close = closes.at(-1)!;
  const sma50 = sma(closes, 50)!;
  const sma200 = sma(closes, 200)!;
  const ret20 = changePct(closes, MONTH);
  const ret60 = changePct(closes, QUARTER);
  if (ret20 === null || ret60 === null || !(close > 0)) return "prices are incomplete";

  const year = bars.slice(-YEAR);
  const high = Math.max(...year.map((bar) => bar.h));
  const low = Math.min(...year.map((bar) => bar.l));
  const fromHigh = pctOver(close, high);
  const recent = bars.slice(-MONTH);
  const avgDollarVolume = recent.reduce((sum, bar) => sum + bar.c * bar.v, 0) / recent.length;
  const rsi14 = rsi(closes);
  const range = atr(bars);

  const aboveSma50 = close > sma50;
  const aboveSma200 = close > sma200;
  const stacked = sma50 > sma200;
  const trendPoints = Number(aboveSma50) + Number(aboveSma200) + Number(stacked);
  let setup: Setup;
  if (trendPoints === 3 && fromHigh >= -3) setup = "near highs";
  else if (stacked && aboveSma200 && Math.abs(pctOver(close, sma50)) <= 3 && (rsi14 ?? 50) <= 55) {
    setup = "pullback in uptrend";
  } else if (trendPoints === 3) setup = "uptrend";
  else if (!aboveSma50 && !aboveSma200) setup = "downtrend";
  else if (aboveSma50 && !aboveSma200) setup = "recovering";
  else setup = "mixed";

  return {
    listing,
    close,
    change: changes(closes),
    // Rounded so that equal moves rank as equal, not by floating-point noise.
    ret20: round(ret20, 6),
    ret60: round(ret60, 6),
    sma50,
    sma200,
    rsi14,
    atrPct: range === null ? null : (range / close) * 100,
    fromHigh: round(fromHigh, 6),
    fromLow: pctOver(close, low),
    avgDollarVolume,
    trendPoints,
    setup,
  };
}

/** Where `value` stands among `all`, from 0 (lowest) to 1 (highest). Ties share the middle. */
export function percentile(value: number, all: readonly number[]): number {
  if (all.length <= 1) return 0.5;
  let below = 0;
  let equal = 0;
  for (const other of all) {
    if (other < value) below++;
    else if (other === value) equal++;
  }
  return (below + (equal - 1) / 2) / (all.length - 1);
}

function flagsOf(stock: Measured): string[] {
  const flags: string[] = [];
  const overSma50 = pctOver(stock.close, stock.sma50);
  if (stock.rsi14 !== null && stock.rsi14 >= 75) flags.push(`overbought: RSI ${round(stock.rsi14, 0)}`);
  if (overSma50 >= 15) flags.push(`extended: ${round(overSma50, 0)}% above its 50-day average`);
  if (stock.atrPct !== null && stock.atrPct >= 5) {
    flags.push(`volatile: a typical day moves ${round(stock.atrPct, 1)}%`);
  }
  const d1 = stock.change.d1;
  if (d1 !== null && (d1 >= 8 || d1 <= -5)) flags.push(`moved ${d1}% on the last day: read the news`);
  return flags;
}

function breadthOf(stocks: readonly Measured[]): Breadth | null {
  if (stocks.length === 0) return null;
  const share = (test: (stock: Measured) => boolean): number =>
    round((stocks.filter(test).length / stocks.length) * 100, 0);
  return {
    stocks: stocks.length,
    above_sma50_pct: share((s) => s.close > s.sma50),
    above_sma200_pct: share((s) => s.close > s.sma200),
    up_over_20d_pct: share((s) => s.ret20 > 0),
    within_3pct_of_52w_high: stocks.filter((s) => s.fromHigh >= -3).length,
    within_3pct_of_52w_low: stocks.filter((s) => s.fromLow <= 3).length,
  };
}

const signed = (value: number | null): string =>
  value === null ? "n/a" : `${value > 0 ? "+" : ""}${value}%`;

export interface ScanInput {
  listings: readonly Listing[];
  benchmarks: readonly { symbol: string; name: string }[];
  sectors: readonly { symbol: string; name: string }[];
  /** Completed daily bars by symbol, oldest first. */
  bars: Readonly<Record<string, readonly Bar[]>>;
  /** Symbols in the account. Listed under `held` even when they are not candidates. */
  held?: readonly string[];
  /** Which stocks may be candidates. Breadth always covers every stock scanned. */
  region?: "all" | "us" | "europe";
  limit?: number;
  /** Today's move so far by symbol, in percent. */
  today?: Readonly<Record<string, number>>;
  config?: Pick<RiskConfig, "minPrice" | "minAvgDollarVolume">;
}

export function scan(input: ScanInput): ScanResult {
  const { listings, bars, region = "all", limit = 10, config = RISK } = input;
  const skipped: { symbol: string; reason: string }[] = [];
  const measured: Measured[] = [];
  for (const listing of listings) {
    const result = measure(listing, bars[listing.symbol] ?? []);
    if (typeof result === "string") skipped.push({ symbol: listing.symbol, reason: result });
    else measured.push(result);
  }

  const benchmarks = input.benchmarks
    .map((fund) => readFund(fund.symbol, fund.name, bars[fund.symbol] ?? []))
    .filter((fund): fund is FundRead => fund !== null);
  const sectors = input.sectors
    .map((fund) => readFund(fund.symbol, fund.name, bars[fund.symbol] ?? []))
    .filter((fund): fund is FundRead => fund !== null)
    .sort((a, b) => (b.change_pct.d20 ?? -Infinity) - (a.change_pct.d20 ?? -Infinity));

  // The first benchmark is the yardstick: the S&P 500 fund, or the European index
  // for a European scan. Without it, strength is the stock's own change.
  const sp500 = benchmarks[0];
  const sp500Ret60 = sp500?.change_pct.d60 ?? null;

  const ret60s = measured.map((stock) => stock.ret60);
  const ret20s = measured.map((stock) => stock.ret20);
  const fromHighs = measured.map((stock) => stock.fromHigh);
  const read = (stock: Measured): StockRead => {
    const raw =
      35 * percentile(stock.ret60, ret60s) +
      20 * percentile(stock.ret20, ret20s) +
      30 * (stock.trendPoints / 3) +
      15 * percentile(stock.fromHigh, fromHighs) -
      (stock.rsi14 !== null && stock.rsi14 >= 75 ? 10 : 0);
    const today = input.today?.[stock.listing.symbol];
    return {
      symbol: stock.listing.symbol,
      name: stock.listing.name,
      region: stock.listing.region,
      ...(stock.listing.country ? { country: stock.listing.country } : {}),
      setup: stock.setup,
      score: Math.max(0, Math.min(100, Math.round(raw))),
      close: round(stock.close),
      change_pct: stock.change,
      vs_index_60d: sp500Ret60 === null ? null : round(stock.ret60 - sp500Ret60),
      index: sp500?.name ?? null,
      rsi14: roundOrNull(stock.rsi14, 0),
      vs_sma50_pct: round(pctOver(stock.close, stock.sma50)),
      vs_sma200_pct: round(pctOver(stock.close, stock.sma200)),
      from_52w_high_pct: round(stock.fromHigh),
      atr_pct: roundOrNull(stock.atrPct, 1),
      avg_daily_value_m: round(stock.avgDollarVolume / 1e6, 0),
      currency: stock.listing.currency ?? "USD",
      ...(stock.listing.currency ? { trade_as: stock.listing.tradeAs ?? null } : {}),
      flags: flagsOf(stock),
      ...(today === undefined ? {} : { today_pct: round(today) }),
    };
  };

  const inRegion = (stock: Measured): boolean =>
    region === "all" || stock.listing.region.toLowerCase() === region;
  // The price and liquidity rules are in dollars, so they apply to US listings. A
  // home listing is in its own currency and is an index member, liquid by design.
  const tradable = (stock: Measured): boolean =>
    stock.listing.currency !== undefined ||
    (stock.close >= config.minPrice && stock.avgDollarVolume >= config.minAvgDollarVolume);
  const uptrend = measured.filter((stock) => stock.trendPoints >= 2);
  const candidates = uptrend
    .filter((stock) => inRegion(stock) && tradable(stock))
    .map(read)
    .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);

  const heldSet = new Set(input.held ?? []);
  const held = measured.filter((stock) => heldSet.has(stock.listing.symbol)).map(read);

  const all = breadthOf(measured);
  const asOf =
    (bars[sp500?.symbol ?? ""] ?? Object.values(bars).find((series) => series.length > 0) ?? [])
      .at(-1)
      ?.t.slice(0, 10) ?? "";
  if (!all) {
    return {
      as_of: asOf,
      market: { regime: "mixed", read: ["No stock could be scanned."], benchmarks },
      sectors,
      breadth: { all: emptyBreadth, us: null, europe: null },
      candidates: [],
      held: [],
      universe: { listed: listings.length, scanned: 0, in_an_uptrend: 0, skipped },
      method: SCAN_METHOD,
    };
  }

  // The regime comes from the index and from how many stocks take part.
  const regime: ScanResult["market"]["regime"] =
    sp500?.trend === "down" || all.above_sma50_pct < 35
      ? "poor"
      : sp500?.trend === "up" && all.above_sma50_pct >= 55
        ? "favourable"
        : "mixed";
  const marketRead: string[] = [];
  if (sp500) {
    marketRead.push(
      `${sp500.name} (${sp500.symbol}): trend ${sp500.trend}, ${signed(sp500.change_pct.d20)} over 20 days, ` +
        `${signed(sp500.vs_sma50_pct)} against its 50-day average and ${signed(sp500.vs_sma200_pct)} against its 200-day.`,
    );
  }
  marketRead.push(
    `${all.above_sma50_pct}% of the ${all.stocks} stocks scanned are above their 50-day average and ` +
      `${all.above_sma200_pct}% above their 200-day. ${all.within_3pct_of_52w_high} are within 3% of a 52-week high, ` +
      `${all.within_3pct_of_52w_low} within 3% of a 52-week low.`,
  );
  if (sectors.length >= 4) {
    const name = (fund: FundRead): string => `${fund.name} (${signed(fund.change_pct.d20)})`;
    marketRead.push(
      `Strongest sectors over 20 days: ${sectors.slice(0, 2).map(name).join(", ")}. ` +
        `Weakest: ${sectors.slice(-2).reverse().map(name).join(", ")}.`,
    );
  }
  const europe = benchmarks.find((fund) => fund.name === "Europe");
  if (europe && sp500) {
    marketRead.push(
      `Europe (${europe.symbol}): ${signed(europe.change_pct.d20)} over 20 days against ${signed(sp500.change_pct.d20)} for the S&P 500; trend ${europe.trend}.`,
    );
  }
  marketRead.push(
    regime === "poor"
      ? "Conditions are poor for new buys: the index is in a downtrend or few stocks are holding their averages. Strong stocks fail more often in such a market."
      : regime === "favourable"
        ? "Conditions favour buying strength: the index is in an uptrend and most stocks take part."
        : "Conditions are mixed: be selective and keep positions small.",
  );

  return {
    as_of: asOf,
    market: { regime, read: marketRead, benchmarks },
    sectors,
    breadth: {
      all,
      us: breadthOf(measured.filter((stock) => stock.listing.region === "US")),
      europe: breadthOf(measured.filter((stock) => stock.listing.region === "Europe")),
    },
    candidates,
    held,
    universe: {
      listed: listings.length,
      scanned: measured.length,
      in_an_uptrend: uptrend.length,
      skipped,
    },
    method: SCAN_METHOD,
  };
}

const emptyBreadth: Breadth = {
  stocks: 0,
  above_sma50_pct: 0,
  above_sma200_pct: 0,
  up_over_20d_pct: 0,
  within_3pct_of_52w_high: 0,
  within_3pct_of_52w_low: 0,
};

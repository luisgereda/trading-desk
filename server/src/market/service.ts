import {
  AlpacaError,
  getAsset,
  getClock,
  getDailyBars,
  getDailyBarsFor,
  getPositions,
  getTodayMoves,
  type Clock,
} from "../broker/alpaca.js";
import { EodhdError, getEodBars, getEodBarsFor, searchListings } from "../data/eodhd.js";
import { ToolError } from "../errors.js";
import { europeanExchange, isEuropeanListing } from "./listings.js";
import {
  changePct,
  rsi,
  smaSeries,
  swingLevels,
  type Bar,
} from "../technical/indicators.js";
import { scan, type ScanResult } from "./scan.js";
import { config } from "../config.js";
import {
  BENCHMARKS,
  EUROPE_BENCHMARK,
  EUROPE_HOME,
  EUROPE_US_LISTINGS,
  SECTORS,
  UNIVERSE,
  type Listing,
} from "./universe.js";

/**
 * The list the Alpaca scan ranks. On EODHD's free plan the European companies'
 * US listings are part of it; on a paid plan their home listings are scanned
 * instead, so each company is in one list only.
 */
export const usScanList = (): readonly Listing[] =>
  config.eodhdPlan === "paid" ? UNIVERSE : [...UNIVERSE, ...EUROPE_US_LISTINGS];

/** While the market is open, today's bar is part of a session: leave it out. */
export function completedBars<T extends { t: string }>(bars: readonly T[], clock: Clock): T[] {
  const today = clock.timestamp.slice(0, 10);
  const last = bars.at(-1);
  return clock.is_open && last && last.t.slice(0, 10) === today ? bars.slice(0, -1) : [...bars];
}

/** Daily bars change once a day, so the whole list is read at most every ten minutes. */
const CACHE_MS = 10 * 60_000;
let cache: { at: number; bars: Record<string, Bar[]>; marketOpen: boolean } | undefined;
let loading: Promise<NonNullable<typeof cache>> | undefined;

async function marketBars(signal?: AbortSignal): Promise<NonNullable<typeof cache>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  // Two questions at once share one read.
  loading ??= (async () => {
    const symbols = [...usScanList(), ...BENCHMARKS, ...SECTORS].map((entry) => entry.symbol);
    const [raw, clock] = await Promise.all([getDailyBarsFor(symbols, 420, signal), getClock(signal)]);
    const bars: Record<string, Bar[]> = {};
    for (const [symbol, series] of Object.entries(raw)) bars[symbol] = completedBars(series, clock);
    cache = { at: Date.now(), bars, marketOpen: clock.is_open };
    return cache;
  })().finally(() => {
    loading = undefined;
  });
  return loading;
}

/** European prices come from EODHD, read at most every six hours: one request per listing. */
const EUROPE_CACHE_MS = 6 * 3_600_000;
type EuropeBars = { at: number; bars: Record<string, Bar[]>; failed: { symbol: string; reason: string }[] };
let europeCache: EuropeBars | undefined;
let europeLoading: Promise<EuropeBars> | undefined;

async function europeBars(signal?: AbortSignal): Promise<EuropeBars> {
  if (europeCache && Date.now() - europeCache.at < EUROPE_CACHE_MS) return europeCache;
  europeLoading ??= (async () => {
    const symbols = [...EUROPE_HOME.map((listing) => listing.symbol), EUROPE_BENCHMARK.symbol];
    const { bars, failed } = await getEodBarsFor(symbols, 420, signal);
    europeCache = { at: Date.now(), bars, failed };
    return europeCache;
  })().finally(() => {
    europeLoading = undefined;
  });
  return europeLoading;
}

export interface ScanOptions {
  region?: "all" | "us" | "europe";
  limit?: number;
}

export type MarketScan = ScanResult & {
  /** The European home listings' own market read, when they were scanned. */
  europe?: { regime: ScanResult["market"]["regime"]; read: string[]; index: ScanResult["market"]["benchmarks"] };
  /** What could not be scanned, in words. */
  notes?: string[];
};

/** The scan on US listings: the fixed list, plus whatever the account holds. */
async function usScan(options: ScanOptions, signal?: AbortSignal): Promise<ScanResult> {
  const [{ bars, marketOpen }, positions] = await Promise.all([marketBars(signal), getPositions(signal)]);
  const held = positions.filter((position) => position.qty > 0).map((position) => position.symbol);

  // A holding outside the list is scanned too, so `held` is complete.
  const listed = new Set(usScanList().map((listing) => listing.symbol));
  const extra = held.filter((symbol) => !listed.has(symbol));
  let allBars: Record<string, readonly Bar[]> = bars;
  if (extra.length > 0) {
    const [raw, clock] = await Promise.all([getDailyBarsFor(extra, 420, signal), getClock(signal)]);
    allBars = { ...bars };
    for (const symbol of extra) allBars[symbol] = completedBars(raw[symbol] ?? [], clock);
  }
  const listings = [
    ...usScanList(),
    ...extra.map((symbol) => ({ symbol, name: symbol, region: "US" as const })),
  ];

  const input = {
    listings,
    benchmarks: BENCHMARKS,
    sectors: SECTORS,
    bars: allBars,
    held,
    region: options.region,
    limit: options.limit,
  };
  const result = scan(input);
  if (!marketOpen) return result;

  // During the session, add how far each stock named has moved today.
  try {
    const named = [...result.candidates, ...result.held].map((stock) => stock.symbol);
    const today = await getTodayMoves([...new Set(named)], signal);
    return scan({ ...input, today });
  } catch (error) {
    console.warn("market scan: today's moves unavailable:", error instanceof Error ? error.message : error);
    return result;
  }
}

/** The scan on European home listings, measured against the STOXX Europe 600. */
async function europeScan(limit: number, signal?: AbortSignal): Promise<ScanResult> {
  const { bars, failed } = await europeBars(signal);
  const result = scan({ listings: EUROPE_HOME, benchmarks: [EUROPE_BENCHMARK], sectors: [], bars, limit });
  const failedSet = new Set(failed.map((entry) => entry.symbol));
  return {
    ...result,
    universe: {
      ...result.universe,
      // A listing EODHD refused is named with EODHD's reason, not as "no bars".
      skipped: [...failed, ...result.universe.skipped.filter((entry) => !failedSet.has(entry.symbol))],
    },
  };
}

/**
 * The market scan. US: about 150 US companies and the European companies listed
 * only in the US. Europe: those, plus about 390 European companies on their home
 * exchange. All: both, each stock ranked within its own list.
 */
export async function marketScan(options: ScanOptions = {}, signal?: AbortSignal): Promise<MarketScan> {
  const region = options.region ?? "all";
  const limit = options.limit ?? 10;
  const us = await usScan({ region, limit }, signal);
  if (region === "us") return us;
  if (config.eodhdPlan === "free") {
    return {
      ...us,
      notes: [
        "On the free data plan the scan covers European companies through their US listings (about 60, priced in " +
          "dollars and tradable). A company listed only in Europe, such as KPN or Acomo, is not in the scan, but " +
          "can be researched one at a time: find its ticker with find_listing.",
      ],
    };
  }

  let europe: ScanResult;
  try {
    europe = await europeScan(limit, signal);
  } catch (error) {
    if (!(error instanceof EodhdError)) throw error;
    return {
      ...us,
      notes: [`European home listings were not scanned: ${error.message}`],
    };
  }

  const candidates = [...us.candidates, ...europe.candidates]
    .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
  const index = europe.market.benchmarks;
  return {
    ...us,
    as_of: region === "europe" ? europe.as_of || us.as_of : us.as_of,
    market:
      region === "europe"
        ? { regime: europe.market.regime, read: europe.market.read, benchmarks: [...index, ...us.market.benchmarks] }
        : us.market,
    europe: { regime: europe.market.regime, read: europe.market.read, index },
    breadth: { ...us.breadth, europe: europe.breadth.all },
    candidates,
    universe: {
      listed: us.universe.listed + europe.universe.listed,
      scanned: us.universe.scanned + europe.universe.scanned,
      in_an_uptrend: us.universe.in_an_uptrend + europe.universe.in_an_uptrend,
      skipped: [...us.universe.skipped, ...europe.universe.skipped],
    },
    notes: [
      "European home listings are priced in their own currency and are for analysis: the paper broker can " +
        "trade one only through the US listing named in trade_as.",
    ],
  };
}

/** What the page's market overview draws: the scan without its stock lists. */
export async function marketOverview(signal?: AbortSignal) {
  const { bars } = await marketBars(signal);
  const { as_of, market, sectors, breadth, universe } = scan({
    listings: usScanList(),
    benchmarks: BENCHMARKS,
    sectors: SECTORS,
    bars,
    limit: 0,
  });
  return { as_of, regime: market.regime, read: market.read, benchmarks: market.benchmarks, sectors, breadth, scanned: universe.scanned };
}

export type ChartRange = "3m" | "6m" | "1y";
const RANGE_BARS: Record<ChartRange, number> = { "3m": 63, "6m": 126, "1y": 252 };

export interface ChartData {
  symbol: string;
  name: string;
  /** The currency of every price in the chart: USD for a US listing. */
  currency: string;
  as_of: string;
  range: ChartRange;
  points: { t: string; c: number; v: number; sma50: number | null; sma200: number | null }[];
  stats: {
    close: number;
    change_pct: { d1: number | null; d20: number | null; d60: number | null };
    rsi14: number | null;
    support: number | null;
    resistance: number | null;
    high_52w: number;
    low_52w: number;
  };
}

const charts = new Map<string, { at: number; data: ChartData }>();
const round = (value: number, digits = 2): number => Number(value.toFixed(digits));
const roundOrNull = (value: number | null, digits = 2): number | null =>
  value === null ? null : round(value, digits);

/** The series a price chart draws, computed here so the page and the agent see the same figures. */
export function buildChart(
  symbol: string,
  name: string,
  bars: readonly Bar[],
  range: ChartRange,
  currency = "USD",
): ChartData {
  const closes = bars.map((bar) => bar.c);
  const sma50 = smaSeries(closes, 50);
  const sma200 = smaSeries(closes, 200);
  const from = Math.max(0, bars.length - RANGE_BARS[range]);
  const year = bars.slice(-252);
  const levels = swingLevels(bars);
  return {
    symbol,
    name,
    currency,
    as_of: bars.at(-1)!.t.slice(0, 10),
    range,
    points: bars.slice(from).map((bar, i) => ({
      t: bar.t.slice(0, 10),
      c: round(bar.c),
      v: bar.v,
      sma50: roundOrNull(sma50[from + i] ?? null),
      sma200: roundOrNull(sma200[from + i] ?? null),
    })),
    stats: {
      close: round(closes.at(-1)!),
      change_pct: {
        d1: roundOrNull(changePct(closes, 1)),
        d20: roundOrNull(changePct(closes, 20)),
        d60: roundOrNull(changePct(closes, 60)),
      },
      rsi14: roundOrNull(rsi(closes), 0),
      support: roundOrNull(levels.support[0] ?? null),
      resistance: roundOrNull(levels.resistance[0] ?? null),
      high_52w: round(Math.max(...year.map((bar) => bar.h))),
      low_52w: round(Math.min(...year.map((bar) => bar.l))),
    },
  };
}

/** The scan list's short name, else Alpaca's without the share-class wording. */
export function displayName(symbol: string, assetName: string): string {
  const listed = [...UNIVERSE, ...EUROPE_HOME].find((listing) => listing.symbol === symbol || listing.tradeAs === symbol)?.name;
  if (listed) return listed;
  const short = assetName
    .replace(/\s+(Common Stock|Common Shares|Ordinary Shares?|American Depositary (Shares|Receipts?)|New York Registry Shares|Class [A-C]\b).*$/i, "")
    .replace(/[\s,]+$/, "");
  return short || symbol;
}

export async function chartData(symbol: string, range: ChartRange, signal?: AbortSignal): Promise<ChartData> {
  const key = `${symbol}:${range}`;
  const hit = charts.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  if (isEuropeanListing(symbol)) {
    const data = buildChart(symbol, await europeanName(symbol, signal), await homeBars(symbol, 700, signal), range, europeanExchange(symbol)!.currency);
    charts.set(key, { at: Date.now(), data });
    return data;
  }
  const [asset, raw, clock] = await Promise.all([
    getAsset(symbol, signal),
    // A year of chart plus the 200 bars its first 200-day average needs.
    getDailyBars(symbol, 700, signal),
    getClock(signal),
  ]).catch((error: unknown) => {
    if (error instanceof AlpacaError && (error.status === 404 || error.status === 422)) {
      throw new ToolError(`there is no US listing with this ticker. The desk reads US exchange listings only.`);
    }
    throw error;
  });
  const bars = completedBars(raw, clock);
  if (bars.length < 30) throw new ToolError(`${symbol} has only ${bars.length} daily bars, too few to chart.`);
  const data = buildChart(symbol, displayName(symbol, asset.name), bars, range);
  charts.set(key, { at: Date.now(), data });
  return data;
}

/** Completed daily bars of a European home listing, with a plain error when there are too few. */
export async function homeBars(symbol: string, calendarDays: number, signal?: AbortSignal): Promise<Bar[]> {
  const bars = await getEodBars(symbol, calendarDays, signal).catch((error: unknown) => {
    if (error instanceof EodhdError && error.status === 404) {
      throw new ToolError(`EODHD has no listing ${symbol}. Use find_listing to look the company up by name.`);
    }
    throw error;
  });
  if (bars.length < 30) throw new ToolError(`${symbol} has only ${bars.length} daily bars, too few to analyse.`);
  return bars;
}

const names = new Map<string, string>();

/** The scan list's name for a European listing, else the name EODHD's search gives it. */
export async function europeanName(symbol: string, signal?: AbortSignal): Promise<string> {
  const listed = EUROPE_HOME.find((listing) => listing.symbol === symbol)?.name;
  if (listed) return listed;
  const known = names.get(symbol);
  if (known) return known;
  try {
    const found = (await searchListings(symbol.split(".")[0]!, signal)).find((entry) => entry.ticker === symbol);
    if (found) {
      names.set(symbol, found.name);
      return found.name;
    }
  } catch {
    // The name is a nicety: the chart still draws with the ticker.
  }
  return symbol;
}

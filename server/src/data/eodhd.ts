import { config } from "../config.js";
import type { Store } from "../db/store.js";
import { ToolError } from "../errors.js";
import type { Bar } from "../technical/indicators.js";
import { europeanExchange, EUROPEAN_EXCHANGES } from "../market/listings.js";

/**
 * EODHD: daily prices for European home listings (Amsterdam, Paris, Xetra,
 * London and the rest), which Alpaca does not reach. Analysis only: the paper
 * broker cannot trade these listings.
 */

export class EodhdError extends ToolError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Where answers are saved and requests counted, so a restart spends nothing. The
 * server sets it at start; without it (tests, scripts) answers stay in memory.
 */
let saved: Pick<Store, "cached" | "saveCached" | "usage" | "addUsage"> | undefined;
const memoryUsage = new Map<string, number>();

export function useStore(store: Pick<Store, "cached" | "saveCached" | "usage" | "addUsage">): void {
  saved = store;
}

const utcDay = (date = new Date()): string => date.toISOString().slice(0, 10);

/** Requests made today, the day as EODHD counts it (it resets at midnight GMT). */
export function requestsToday(): number {
  return saved ? saved.usage("eodhd", utcDay()) : (memoryUsage.get(utcDay()) ?? 0);
}

export function requestsLeftToday(): number {
  return Math.max(0, config.eodhdDailyCalls - requestsToday());
}

function countRequest(cost: number): void {
  if (requestsToday() + cost > config.eodhdDailyCalls) {
    throw new EodhdError(
      `today's ${config.eodhdDailyCalls} EODHD requests are used up (they reset at midnight GMT, 01:00 in Amsterdam). ` +
        "European listings already read today still work.",
      429,
    );
  }
  if (saved) saved.addUsage("eodhd", utcDay(), cost);
  else memoryUsage.set(utcDay(), requestsToday() + cost);
}

/**
 * Whether an exchange may have closed since `fetched`: a weekday 17:00 UTC lies
 * between then and now. Until then a saved price series is as new as any.
 */
export function newCloseSince(fetched: Date, now = new Date()): boolean {
  const day = new Date(Date.UTC(fetched.getUTCFullYear(), fetched.getUTCMonth(), fetched.getUTCDate(), 17));
  for (; day <= now; day.setUTCDate(day.getUTCDate() + 1)) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && day > fetched) return true;
  }
  return false;
}

/** Answers that keep: a search result is good for a month. */
const SEARCH_KEEP_MS = 30 * 86_400_000;

async function call<T>(
  path: string,
  query: Record<string, string>,
  signal?: AbortSignal,
  cost = 1,
): Promise<T> {
  if (!config.eodhdKey) {
    throw new EodhdError(
      "EODHD_API_KEY is not set in .env, so European listings cannot be read. US listings still work.",
      401,
    );
  }
  countRequest(cost);
  const url = new URL(`/api${path}`, "https://eodhd.com");
  for (const [key, value] of Object.entries({ ...query, fmt: "json" })) url.searchParams.set(key, value);
  url.searchParams.set("api_token", config.eodhdKey);
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) {
    // The URL carries the key, so only the path is logged.
    console.error(`eodhd ${response.status} ${path}`);
    throw new EodhdError(
      response.status === 404
        ? "EODHD has no listing with this ticker."
        : response.status === 401
          ? "EODHD refused the key in .env."
          : response.status === 402 || response.status === 403
            ? "the EODHD plan does not include this data, or today's request allowance is used up."
            : response.status === 429
              ? "EODHD's rate limit was reached; try again in a minute."
              : `EODHD answered ${response.status}.`,
      response.status,
    );
  }
  return (await response.json()) as T;
}

interface EodRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adjusted_close: number;
  volume: number;
}

/**
 * Today's bar is left out until the exchange has closed: 17:00 UTC is after the
 * close of every exchange in the list.
 */
export function completedEod<T extends { t: string }>(bars: readonly T[], now = new Date()): T[] {
  const today = now.toISOString().slice(0, 10);
  const last = bars.at(-1);
  return last && last.t.slice(0, 10) === today && now.getUTCHours() < 17 ? bars.slice(0, -1) : [...bars];
}

/** Turns EODHD rows into bars adjusted for splits and dividends, so every average is like for like. */
export function toBars(rows: readonly EodRow[]): Bar[] {
  return rows
    .filter((row) => row.close > 0 && row.adjusted_close > 0)
    .map((row) => {
      const factor = row.adjusted_close / row.close;
      return {
        t: `${row.date}T00:00:00Z`,
        o: row.open * factor,
        h: row.high * factor,
        l: row.low * factor,
        c: row.adjusted_close,
        v: row.volume,
      };
    });
}

const barsCache = new Map<string, { at: Date; bars: Bar[] }>();

/**
 * Completed daily bars of a European listing, oldest first, in its own currency.
 * One request reads all the history the plan gives (a year on the free plan, about
 * two on a paid one); it is saved and used again until the next close.
 */
export async function getEodBars(symbol: string, calendarDays = 420, signal?: AbortSignal): Promise<Bar[]> {
  const from = new Date(Date.now() - calendarDays * 86_400_000).toISOString().slice(0, 10);
  const pick = (bars: readonly Bar[]): Bar[] => completedEod(bars.filter((bar) => bar.t.slice(0, 10) >= from));

  const inMemory = barsCache.get(symbol);
  if (inMemory && !newCloseSince(inMemory.at)) return pick(inMemory.bars);
  const stored = saved?.cached(`eod:${symbol}`);
  if (stored && !newCloseSince(stored.fetchedAt)) {
    const bars = stored.body as Bar[];
    barsCache.set(symbol, { at: stored.fetchedAt, bars });
    return pick(bars);
  }

  const historyDays = config.eodhdPlan === "paid" ? 730 : 365;
  const start = new Date(Date.now() - historyDays * 86_400_000).toISOString().slice(0, 10);
  const rows = await call<EodRow[]>(`/eod/${encodeURIComponent(symbol)}`, { from: start, period: "d" }, signal);
  const bars = toBars(Array.isArray(rows) ? rows : []);
  barsCache.set(symbol, { at: new Date(), bars });
  saved?.saveCached(`eod:${symbol}`, bars);
  return pick(bars);
}

/**
 * Bars for many listings, a few requests at a time. A listing EODHD cannot serve
 * is left out of the result and named in `failed`.
 */
export async function getEodBarsFor(
  symbols: readonly string[],
  calendarDays: number,
  signal?: AbortSignal,
): Promise<{ bars: Record<string, Bar[]>; failed: { symbol: string; reason: string }[] }> {
  const bars: Record<string, Bar[]> = {};
  const failed: { symbol: string; reason: string }[] = [];
  const queue = [...symbols];
  const worker = async (): Promise<void> => {
    for (let symbol = queue.shift(); symbol !== undefined; symbol = queue.shift()) {
      signal?.throwIfAborted();
      try {
        bars[symbol] = await getEodBars(symbol, calendarDays, signal);
      } catch (error) {
        // A key or plan problem fails every request the same way: stop at the first.
        if (error instanceof EodhdError && [401, 402, 403, 429].includes(error.status)) throw error;
        failed.push({ symbol, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { bars, failed };
}

export interface FoundListing {
  ticker: string;
  name: string;
  exchange: string;
  country: string;
  currency: string;
  isin: string | null;
  last_close: number | null;
  last_close_date: string | null;
}

interface SearchRow {
  Code: string;
  Exchange: string;
  Name: string;
  Type: string;
  Country: string;
  Currency: string;
  ISIN: string | null;
  previousClose?: number;
  previousCloseDate?: string;
}

const EU_CODES = new Set(EUROPEAN_EXCHANGES.map((exchange) => exchange.code));

/**
 * Listings whose name, ticker or ISIN matches, on US and European exchanges only.
 * A US listing comes back as its plain ticker, a European one as CODE.EXCHANGE.
 */
export async function searchListings(query: string, signal?: AbortSignal): Promise<FoundListing[]> {
  const key = `search:${query.trim().toLowerCase()}`;
  const stored = saved?.cached(key);
  let rows: SearchRow[];
  if (stored && Date.now() - stored.fetchedAt.getTime() < SEARCH_KEEP_MS) {
    rows = stored.body as SearchRow[];
  } else {
    rows = await call<SearchRow[]>(`/search/${encodeURIComponent(query)}`, { type: "stock", limit: "30" }, signal);
    saved?.saveCached(key, rows);
  }
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row.Exchange === "US" || EU_CODES.has(row.Exchange))
    .slice(0, 12)
    .map((row) => {
      const ticker = row.Exchange === "US" ? row.Code : `${row.Code}.${row.Exchange}`;
      return {
        ticker,
        name: row.Name,
        exchange:
          row.Exchange === "US" ? "US exchange or OTC" : (europeanExchange(ticker)?.name ?? row.Exchange),
        country: row.Country,
        currency: row.Currency,
        isin: row.ISIN || null,
        last_close: row.previousClose ?? null,
        last_close_date: row.previousCloseDate ?? null,
      };
    });
}

interface NewsRow {
  date: string;
  title: string;
  content: string;
  link: string;
  symbols?: string[];
}

export interface EodhdNews {
  published: string;
  headline: string;
  summary: string;
  url: string;
  symbols: string[];
}

/** News EODHD links to a listing, newest first. */
export async function getEodhdNews(
  symbol: string,
  days: number,
  limit: number,
  signal?: AbortSignal,
): Promise<EodhdNews[]> {
  const from = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  // A news request costs five of the day's requests.
  const rows = await call<NewsRow[]>("/news", { s: symbol, from, limit: String(limit) }, signal, 5);
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    published: row.date,
    headline: row.title,
    summary: row.content.replace(/\s+/g, " ").trim(),
    url: row.link,
    symbols: row.symbols ?? [],
  }));
}

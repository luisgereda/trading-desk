import { config } from "../config.js";
import { ToolError } from "../errors.js";
import type { Bar } from "../technical/indicators.js";

type Query = Record<string, string | number | undefined>;

/** Alpaca refused the request; `status` is its HTTP status. */
export class AlpacaError extends ToolError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(
  base: string,
  path: string,
  query: Query = {},
  signal?: AbortSignal,
  post?: Record<string, unknown>,
): Promise<T> {
  const { keyId, secretKey } = config.alpaca;
  if (!keyId || !secretKey) {
    throw new ToolError(
      "The Alpaca paper keys are not set in .env, so the account and market data cannot be read.",
    );
  }
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(url, {
    method: post ? "POST" : "GET",
    headers: {
      "APCA-API-KEY-ID": keyId,
      "APCA-API-SECRET-KEY": secretKey,
      ...(post ? { "content-type": "application/json" } : {}),
    },
    body: post ? JSON.stringify(post) : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error(`alpaca ${response.status} ${path}`, body);
    // An order Alpaca refuses says why in `message`; that is worth passing on.
    let reason = "";
    if (post) {
      try {
        reason =
          ` ${String((JSON.parse(body) as { message?: unknown }).message ?? "")}`.trimEnd();
      } catch {
        reason = "";
      }
    }
    const hint =
      !post && (response.status === 404 || response.status === 422)
        ? " Check the ticker."
        : "";
    throw new AlpacaError(
      `Alpaca answered ${response.status} for ${path}.${reason}${hint}`,
      response.status,
    );
  }
  return (await response.json()) as T;
}

/** Alpaca sends money and quantities as strings. */
interface RawAccount {
  status: string;
  equity: string;
  last_equity: string;
  cash: string;
  buying_power: string;
}

interface RawPosition {
  symbol: string;
  qty: string;
  side: string;
  avg_entry_price: string;
  current_price: string;
  market_value: string;
  unrealized_pl: string;
  unrealized_plpc: string;
}

export interface Account {
  status: string;
  equity: number;
  lastEquity: number;
  cash: number;
  buyingPower: number;
}

export interface Position {
  symbol: string;
  qty: number;
  side: string;
  avgEntryPrice: number;
  currentPrice: number;
  marketValue: number;
  unrealizedPl: number;
  unrealizedPlPct: number;
}

export async function getAccount(signal?: AbortSignal): Promise<Account> {
  const raw = await call<RawAccount>(
    config.alpaca.tradingUrl,
    "/v2/account",
    {},
    signal,
  );
  return {
    status: raw.status,
    equity: Number(raw.equity),
    lastEquity: Number(raw.last_equity),
    cash: Number(raw.cash),
    buyingPower: Number(raw.buying_power),
  };
}

export async function getPositions(signal?: AbortSignal): Promise<Position[]> {
  const raw = await call<RawPosition[]>(
    config.alpaca.tradingUrl,
    "/v2/positions",
    {},
    signal,
  );
  return raw.map((p) => ({
    symbol: p.symbol,
    qty: Number(p.qty),
    side: p.side,
    avgEntryPrice: Number(p.avg_entry_price),
    currentPrice: Number(p.current_price),
    marketValue: Number(p.market_value),
    unrealizedPl: Number(p.unrealized_pl),
    unrealizedPlPct: Number(p.unrealized_plpc) * 100,
  }));
}

export interface Clock {
  is_open: boolean;
  timestamp: string;
  next_open: string;
  next_close: string;
}

export function getClock(signal?: AbortSignal): Promise<Clock> {
  return call<Clock>(config.alpaca.tradingUrl, "/v2/clock", {}, signal);
}

/** The ranges the account panel's equity chart offers. */
export const HISTORY_RANGES = ["1D", "1W", "1M", "3M", "1Y", "ALL"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

export interface EquityHistory {
  range: HistoryRange;
  /** Oldest first: Unix seconds and the account's equity then. */
  points: { t: number; equity: number }[];
  /** The equity the change is measured from: the close before the first point. */
  base: number;
}

/**
 * The account's equity over a range, from Alpaca's portfolio history. Days before
 * the account existed come back as 0 and are left out.
 */
export async function getEquityHistory(
  range: HistoryRange,
  signal?: AbortSignal,
): Promise<EquityHistory> {
  const query: Query =
    range === "1D"
      ? { period: "1D", timeframe: "5Min" }
      : range === "1W"
        ? { period: "1W", timeframe: "1H" }
        : range === "1M"
          ? { period: "1M", timeframe: "1D" }
          : range === "3M"
            ? { period: "3M", timeframe: "1D" }
            : { period: range === "1Y" ? "1A" : "5A", timeframe: "1D" };
  const raw = await call<{
    timestamp: number[] | null;
    equity: (number | null)[] | null;
    base_value: number | null;
  }>(
    config.alpaca.tradingUrl,
    "/v2/account/portfolio/history",
    { ...query, intraday_reporting: "market_hours" },
    signal,
  );
  const points = (raw.timestamp ?? [])
    .map((t, i) => ({ t, equity: raw.equity?.[i] ?? 0 }))
    .filter((point) => point.equity > 0);
  return { range, points, base: raw.base_value ?? points[0]?.equity ?? 0 };
}

/** Daily bars, oldest first, adjusted for splits. */
export async function getDailyBars(
  symbol: string,
  calendarDays = 420,
  signal?: AbortSignal,
): Promise<Bar[]> {
  const start = new Date(Date.now() - calendarDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const raw = await withFeed((feed) =>
    call<{ bars: Bar[] | null }>(
      config.alpaca.dataUrl,
      `/v2/stocks/${encodeURIComponent(symbol)}/bars`,
      {
        timeframe: "1Day",
        start,
        limit: 1000,
        adjustment: "split",
        feed,
        sort: "asc",
      },
      signal,
    ),
  );
  return raw.bars ?? [];
}

/** The feed the last bars request was answered from. */
export let barsFeed: string = config.alpaca.feed;

/**
 * Runs a bars request on the configured feed. A plan without that feed answers
 * 403; the request then runs once more on iex, whose volumes are one exchange only.
 */
async function withFeed<T>(request: (feed: string) => Promise<T>): Promise<T> {
  try {
    const result = await request(config.alpaca.feed);
    barsFeed = config.alpaca.feed;
    return result;
  } catch (error) {
    if (
      !(error instanceof AlpacaError) ||
      error.status !== 403 ||
      config.alpaca.feed === "iex"
    ) {
      throw error;
    }
    console.warn(
      `alpaca: no access to the ${config.alpaca.feed} feed, using iex (volumes are partial)`,
    );
    const result = await request("iex");
    barsFeed = "iex";
    return result;
  }
}

/** Daily bars for several symbols in one request, oldest first, by symbol. */
export async function getDailyBarsFor(
  symbols: readonly string[],
  calendarDays: number,
  signal?: AbortSignal,
): Promise<Record<string, Bar[]>> {
  if (symbols.length === 0) return {};
  const start = new Date(Date.now() - calendarDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const out: Record<string, Bar[]> = {};
  let pageToken: string | undefined;
  do {
    const page = await withFeed((feed) =>
      call<{
        bars: Record<string, Bar[]> | null;
        next_page_token: string | null;
      }>(
        config.alpaca.dataUrl,
        "/v2/stocks/bars",
        {
          symbols: symbols.join(","),
          timeframe: "1Day",
          start,
          limit: 10_000,
          adjustment: "split",
          feed,
          sort: "asc",
          page_token: pageToken,
        },
        signal,
      ),
    );
    for (const [symbol, bars] of Object.entries(page.bars ?? {})) {
      (out[symbol] ??= []).push(...bars);
    }
    pageToken = page.next_page_token ?? undefined;
  } while (pageToken);
  return out;
}

/** The last trade's price. iex is real time on every plan. */
export async function getLatestPrice(
  symbol: string,
  signal?: AbortSignal,
): Promise<number> {
  const raw = await call<{ trade: { p: number } | null }>(
    config.alpaca.dataUrl,
    `/v2/stocks/${encodeURIComponent(symbol)}/trades/latest`,
    { feed: "iex" },
    signal,
  );
  if (!raw.trade || !(raw.trade.p > 0))
    throw new ToolError(`Alpaca has no recent trade for ${symbol}.`);
  return raw.trade.p;
}

/**
 * Today's move so far, in percent, by symbol: the day's last price against the
 * previous close. From the consolidated feed 15 minutes late, which a free plan
 * may read. A symbol without both prices is left out.
 */
export async function getTodayMoves(
  symbols: readonly string[],
  signal?: AbortSignal,
): Promise<Record<string, number>> {
  if (symbols.length === 0) return {};
  const raw = await call<
    Record<
      string,
      {
        dailyBar?: { c?: number } | null;
        prevDailyBar?: { c?: number } | null;
      } | null
    >
  >(
    config.alpaca.dataUrl,
    "/v2/stocks/snapshots",
    { symbols: symbols.join(","), feed: "delayed_sip" },
    signal,
  );
  const out: Record<string, number> = {};
  for (const [symbol, snapshot] of Object.entries(raw)) {
    const now = snapshot?.dailyBar?.c;
    const before = snapshot?.prevDailyBar?.c;
    if (typeof now === "number" && typeof before === "number" && before > 0) {
      out[symbol] = (now / before - 1) * 100;
    }
  }
  return out;
}

export interface Asset {
  symbol: string;
  name: string;
  class: string;
  status: string;
  tradable: boolean;
}

export function getAsset(symbol: string, signal?: AbortSignal): Promise<Asset> {
  return call<Asset>(
    config.alpaca.tradingUrl,
    `/v2/assets/${encodeURIComponent(symbol)}`,
    {},
    signal,
  );
}

export interface Order {
  id: string;
  client_order_id: string;
  symbol: string;
  side: string;
  status: string;
  qty: string;
  filled_qty: string;
  filled_avg_price: string | null;
  limit_price: string | null;
  submitted_at: string;
}

export interface OrderRequest {
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  limitPrice: number;
  /** Alpaca refuses a second order with the same id, so a retry cannot double an order. */
  clientOrderId: string;
}

/** A day limit order on the paper account. The only place an order leaves this process. */
export function submitOrder(
  order: OrderRequest,
  signal?: AbortSignal,
): Promise<Order> {
  return call<Order>(config.alpaca.tradingUrl, "/v2/orders", {}, signal, {
    symbol: order.symbol,
    side: order.side,
    qty: String(order.qty),
    type: "limit",
    time_in_force: "day",
    limit_price: order.limitPrice.toFixed(2),
    client_order_id: order.clientOrderId,
  });
}

export function getOrder(id: string, signal?: AbortSignal): Promise<Order> {
  return call<Order>(
    config.alpaca.tradingUrl,
    `/v2/orders/${encodeURIComponent(id)}`,
    {},
    signal,
  );
}

export interface NewsItem {
  id: number;
  headline: string;
  summary: string;
  source: string;
  url: string;
  created_at: string;
  symbols: string[];
}

/** Newest first. */
export async function getNews(
  symbol: string,
  days: number,
  limit: number,
  signal?: AbortSignal,
): Promise<NewsItem[]> {
  const start = new Date(Date.now() - days * 86_400_000).toISOString();
  const raw = await call<{ news: NewsItem[] | null }>(
    config.alpaca.dataUrl,
    "/v1beta1/news",
    { symbols: symbol, start, limit, sort: "desc", include_content: "false" },
    signal,
  );
  return raw.news ?? [];
}

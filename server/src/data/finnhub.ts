import { config } from "../config.js";
import { ToolError } from "../errors.js";

/**
 * Finnhub covers what Alpaca lacks: the company's industry, its next earnings
 * date, and financial ratios.
 */

async function call<T>(path: string, query: Record<string, string>, signal?: AbortSignal): Promise<T> {
  if (!config.finnhubKey) {
    throw new ToolError("The Finnhub key is not set in .env, so fundamentals and earnings dates cannot be read.");
  }
  const url = new URL(path, "https://finnhub.io");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(url, {
    headers: { "X-Finnhub-Token": config.finnhubKey },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    console.error(`finnhub ${response.status} ${path}`);
    throw new ToolError(
      response.status === 429
        ? "Finnhub's rate limit was reached; try again in a minute."
        : `Finnhub answered ${response.status} for ${path}.`,
    );
  }
  return (await response.json()) as T;
}

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

export interface Profile {
  name: string | null;
  /** Finnhub's industry, such as "Semiconductors". The desk's sector limit groups by it. */
  industry: string | null;
  /** In millions of dollars. */
  marketCapMillions: number | null;
  /** Two-letter country of the company, such as NL. */
  country: string | null;
  /** The currency the company reports in, such as EUR. */
  currency: string | null;
}

const profiles = new Map<string, { at: number; profile: Profile }>();
const DAY_MS = 86_400_000;

/** Cached for a day: a company's industry does not change between questions. */
export async function getProfile(symbol: string, signal?: AbortSignal): Promise<Profile> {
  const cached = profiles.get(symbol);
  if (cached && Date.now() - cached.at < DAY_MS) return cached.profile;
  const raw = await call<{
    name?: string;
    finnhubIndustry?: string;
    marketCapitalization?: number;
    country?: string;
    currency?: string;
  }>(
    "/api/v1/stock/profile2",
    { symbol },
    signal,
  );
  const profile: Profile = {
    name: raw.name || null,
    industry: raw.finnhubIndustry || null,
    marketCapMillions: raw.marketCapitalization ?? null,
    country: raw.country || null,
    currency: raw.currency || null,
  };
  profiles.set(symbol, { at: Date.now(), profile });
  return profile;
}

export interface NextEarnings {
  /** The next report's date, or null when Finnhub lists none in the next 120 days. */
  date: string | null;
  /** Calendar days from today to that date. */
  daysTo: number | null;
}

export async function getNextEarnings(
  symbol: string,
  signal?: AbortSignal,
  now: Date = new Date(),
): Promise<NextEarnings> {
  const today = isoDay(now);
  const raw = await call<{ earningsCalendar?: { date?: string }[] }>(
    "/api/v1/calendar/earnings",
    { symbol, from: today, to: isoDay(new Date(now.getTime() + 120 * DAY_MS)) },
    signal,
  );
  const next = (raw.earningsCalendar ?? [])
    .map((row) => row.date)
    .filter((date): date is string => typeof date === "string" && date >= today)
    .sort()[0];
  if (!next) return { date: null, daysTo: null };
  return { date: next, daysTo: Math.round((Date.parse(next) - Date.parse(today)) / DAY_MS) };
}

/** Finnhub's name for each figure the analyst is given, and what we call it. */
const METRICS: Record<string, Record<string, string>> = {
  valuation: {
    pe_ttm: "peTTM",
    forward_pe: "forwardPE",
    peg_ttm: "pegTTM",
    price_to_sales_ttm: "psTTM",
    price_to_book: "pb",
    ev_to_ebitda_ttm: "evEbitdaTTM",
    price_to_free_cash_flow_ttm: "pfcfShareTTM",
    ev_to_free_cash_flow_ttm: "currentEv/freeCashFlowTTM",
    market_cap_usd_millions: "marketCapitalization",
    enterprise_value_usd_millions: "enterpriseValue",
  },
  growth_pct: {
    revenue_ttm_yoy: "revenueGrowthTTMYoy",
    revenue_quarter_yoy: "revenueGrowthQuarterlyYoy",
    revenue_5y_annualised: "revenueGrowth5Y",
    eps_ttm_yoy: "epsGrowthTTMYoy",
    eps_quarter_yoy: "epsGrowthQuarterlyYoy",
    eps_5y_annualised: "epsGrowth5Y",
  },
  profitability_pct: {
    gross_margin_ttm: "grossMarginTTM",
    operating_margin_ttm: "operatingMarginTTM",
    net_margin_ttm: "netProfitMarginTTM",
    net_margin_5y_avg: "netProfitMargin5Y",
    return_on_equity_ttm: "roeTTM",
    return_on_assets_ttm: "roaTTM",
  },
  financial_health: {
    total_debt_to_equity: "totalDebt/totalEquityQuarterly",
    long_term_debt_to_equity: "longTermDebt/equityQuarterly",
    current_ratio: "currentRatioQuarterly",
    quick_ratio: "quickRatioQuarterly",
    interest_coverage_ttm: "netInterestCoverageTTM",
  },
  per_share: {
    eps_ttm: "epsTTM",
    cash_flow_per_share_ttm: "cashFlowPerShareTTM",
    book_value_per_share: "bookValuePerShareQuarterly",
    dividend_yield_pct: "dividendYieldIndicatedAnnual",
    payout_ratio_ttm_pct: "payoutRatioTTM",
  },
  market: {
    beta: "beta",
    high_52w: "52WeekHigh",
    low_52w: "52WeekLow",
    return_52w_pct: "52WeekPriceReturnDaily",
    return_vs_sp500_52w_pct: "priceRelativeToS&P50052Week",
  },
};

/** Quarterly series worth seeing as a trend. */
const TRENDS: Record<string, string> = {
  eps: "eps",
  gross_margin: "grossMargin",
  net_margin: "netMargin",
  free_cash_flow_margin: "fcfMargin",
};

type Section = Record<string, number | null>;

export interface Fundamentals {
  symbol: string;
  company: string | null;
  industry: string | null;
  source: "Finnhub basic financials";
  /** Set for a company that reports in another currency than its US share trades in. */
  currency_note: string | null;
  next_earnings: NextEarnings;
  valuation: Section;
  growth_pct: Section;
  profitability_pct: Section;
  financial_health: Section;
  per_share: Section;
  market: Section;
  /** The last five quarters, newest first. Margins are fractions of revenue. */
  quarterly_trend: Record<string, { period: string; value: number }[]>;
  missing: string[];
}

const round = (value: number): number => Number(value.toFixed(Math.abs(value) >= 100 ? 1 : 3));

/** About thirty figures out of the 130 and 190 KiB that Finnhub sends. */
export async function getFundamentals(symbol: string, signal?: AbortSignal): Promise<Fundamentals> {
  const [raw, profile, nextEarnings] = await Promise.all([
    call<{
      metric?: Record<string, unknown>;
      series?: { quarterly?: Record<string, { period?: string; v?: number }[]> };
    }>("/api/v1/stock/metric", { symbol, metric: "all" }, signal),
    getProfile(symbol, signal),
    getNextEarnings(symbol, signal),
  ]);
  const metric = raw.metric ?? {};
  if (Object.keys(metric).length === 0) {
    throw new ToolError(`Finnhub has no financial data for ${symbol}. It may be an ETF or an unsupported listing.`);
  }

  const missing: string[] = [];
  const section = (name: string): Section =>
    Object.fromEntries(
      Object.entries(METRICS[name] ?? {}).map(([label, key]) => {
        const value = metric[key];
        if (typeof value !== "number" || !Number.isFinite(value)) {
          missing.push(label);
          return [label, null];
        }
        return [label, round(value)];
      }),
    );

  const quarterly = raw.series?.quarterly ?? {};
  const quarterlyTrend = Object.fromEntries(
    Object.entries(TRENDS).map(([label, key]) => [
      label,
      (quarterly[key] ?? [])
        .filter((point): point is { period: string; v: number } =>
          typeof point.period === "string" && typeof point.v === "number",
        )
        .sort((a, b) => b.period.localeCompare(a.period))
        .slice(0, 5)
        .map((point) => ({ period: point.period, value: round(point.v) })),
    ]),
  );

  return {
    symbol,
    company: profile.name,
    industry: profile.industry,
    source: "Finnhub basic financials",
    currency_note:
      profile.currency && profile.currency !== "USD"
        ? `The company (${profile.country ?? "outside the US"}) reports in ${profile.currency}; its US share trades in USD and may stand for a different number of ordinary shares. Ratios and percentages compare as usual. Per-share figures and market value may be in ${profile.currency}: do not set them against the dollar share price.`
        : null,
    next_earnings: nextEarnings,
    valuation: section("valuation"),
    growth_pct: section("growth_pct"),
    profitability_pct: section("profitability_pct"),
    financial_health: section("financial_health"),
    per_share: section("per_share"),
    market: section("market"),
    quarterly_trend: quarterlyTrend,
    missing,
  };
}

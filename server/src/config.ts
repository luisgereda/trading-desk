const PAPER_URL = "https://paper-api.alpaca.markets";

const tradingUrl = (process.env.ALPACA_BASE_URL || PAPER_URL).replace(/\/+$/, "");

// This desk trades on paper only. Any other broker URL stops the process before
// a single tool is registered.
if (tradingUrl !== PAPER_URL) {
  throw new Error(
    `ALPACA_BASE_URL must be ${PAPER_URL}. This server never trades a live account.`,
  );
}

export const config = {
  port: Number(process.env.PORT || 8787),
  /** The one person who uses this desk. A generic id, not a name. */
  userId: "trader",
  alpaca: {
    keyId: process.env.ALPACA_KEY_ID || "",
    secretKey: process.env.ALPACA_SECRET_KEY || "",
    tradingUrl,
    dataUrl: "https://data.alpaca.markets",
    /**
     * Feed for daily bars. sip is every exchange, so its volumes are the real ones;
     * iex is one exchange and shows about 2% of the volume.
     */
    feed: process.env.ALPACA_DATA_FEED || "sip",
  },
  finnhubKey: process.env.FINNHUB_API_KEY || "",
  /** Daily prices of European home listings, for analysis only. */
  eodhdKey: process.env.EODHD_API_KEY || "",
  /**
   * free: 20 requests a day and a year of history, so one company at a time and
   * no European scan. paid: the scan of about 390 European listings is on.
   */
  eodhdPlan: process.env.EODHD_PLAN === "paid" ? ("paid" as const) : ("free" as const),
  /** Requests a day the desk lets itself make. EODHD's free plan allows 20. */
  eodhdDailyCalls: Number(process.env.EODHD_DAILY_CALLS || (process.env.EODHD_PLAN === "paid" ? 100_000 : 20)),
  tradingHalted: process.env.TRADING_HALTED === "1",
} as const;

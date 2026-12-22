import { describe, expect, it } from "vitest";
import { percentile, readFund, scan, type ScanInput } from "../src/market/scan.js";
import { buildChart, completedBars, displayName } from "../src/market/service.js";
import { completedEod, newCloseSince, toBars } from "../src/data/eodhd.js";
import { Store } from "../src/db/store.js";
import { europeanExchange, isEuropeanListing, isKnownTicker } from "../src/market/listings.js";
import {
  BENCHMARKS,
  EUROPE_HOME,
  EUROPE_US_LISTINGS,
  SECTORS,
  UNIVERSE,
  type Listing,
} from "../src/market/universe.js";
import { smaSeries, type Bar } from "../src/technical/indicators.js";

const DAY = 86_400_000;
const START = Date.parse("2025-10-01T04:00:00Z");

/** Bars from a list of closes: a 1% daily range around each close. */
function barsFrom(closes: readonly number[], volume = 2_000_000): Bar[] {
  return closes.map((close, i) => ({
    t: new Date(START + i * DAY).toISOString(),
    o: close,
    h: close * 1.005,
    l: close * 0.995,
    c: close,
    v: volume,
  }));
}

/** 260 closes that grow by `dailyPct` a day from `first`. */
const trend = (first: number, dailyPct: number, days = 260): number[] =>
  Array.from({ length: days }, (_, i) => first * (1 + dailyPct / 100) ** i);

const listing = (symbol: string, region: Listing["region"] = "US"): Listing => ({
  symbol,
  name: `${symbol} Inc`,
  region,
  ...(region === "Europe" ? { country: "Germany" } : {}),
});

/** A small market: a rising index, three sectors and five stocks of known character. */
function market(overrides: Partial<ScanInput> = {}): ScanInput {
  const up = trend(100, 0.2); // steady climb: +12.7% over 60 days
  const strong = trend(50, 0.4); // fastest climb
  const down = trend(200, -0.3);
  const flat = Array.from({ length: 260 }, () => 80);
  // An uptrend that gave back the last ten days and sits on its 50-day average.
  const pullback = [...trend(100, 0.25, 250), ...Array.from({ length: 10 }, (_, i) => 100 * 1.0025 ** 249 * (1 - 0.006 * (i + 1)))];
  return {
    listings: [listing("UP"), listing("STRONG"), listing("DOWN"), listing("FLAT"), listing("DIP"), listing("EURO", "Europe")],
    benchmarks: [
      { symbol: "SPY", name: "S&P 500" },
      { symbol: "VGK", name: "Europe" },
    ],
    sectors: [
      { symbol: "XLK", name: "Technology" },
      { symbol: "XLE", name: "Energy" },
      { symbol: "XLU", name: "Utilities" },
      { symbol: "XLF", name: "Financials" },
    ],
    bars: {
      UP: barsFrom(up),
      STRONG: barsFrom(strong),
      DOWN: barsFrom(down),
      FLAT: barsFrom(flat),
      DIP: barsFrom(pullback),
      EURO: barsFrom(trend(30, 0.15)),
      SPY: barsFrom(trend(400, 0.1)),
      VGK: barsFrom(trend(60, 0.05)),
      XLK: barsFrom(trend(100, 0.3)),
      XLE: barsFrom(trend(100, -0.2)),
      XLU: barsFrom(trend(100, 0.05)),
      XLF: barsFrom(trend(100, 0.1)),
    },
    ...overrides,
  };
}

describe("scan", () => {
  it("ranks the strongest uptrend first and leaves downtrends out of the candidates", () => {
    const result = scan(market());
    const symbols = result.candidates.map((stock) => stock.symbol);
    expect(symbols[0]).toBe("STRONG");
    expect(symbols).toContain("UP");
    expect(symbols).not.toContain("DOWN");
    expect(symbols).not.toContain("FLAT");
    expect(result.candidates.map((stock) => stock.score)).toEqual(
      [...result.candidates.map((stock) => stock.score)].sort((a, b) => b - a),
    );
    expect(result.universe).toMatchObject({ listed: 6, scanned: 6, skipped: [] });
  });

  it("names each setup from the averages", () => {
    const { candidates } = scan(market());
    const setupOf = (symbol: string) => candidates.find((stock) => stock.symbol === symbol)?.setup;
    expect(setupOf("STRONG")).toBe("near highs");
    expect(setupOf("DIP")).toBe("pullback in uptrend");
    const all = scan(market({ held: ["DOWN", "FLAT"] })).held;
    expect(all.find((stock) => stock.symbol === "DOWN")?.setup).toBe("downtrend");
  });

  it("measures strength against the S&P 500 fund", () => {
    const { candidates } = scan(market());
    const up = candidates.find((stock) => stock.symbol === "UP")!;
    // 1.002^60 = +12.74%; the index 1.001^60 = +6.18%
    expect(up.change_pct.d60).toBeCloseTo(12.74, 1);
    expect(up.vs_index_60d).toBeCloseTo(12.74 - 6.18, 1);
    expect(up.index).toBe("S&P 500");
    expect(up.currency).toBe("USD");
    expect(up).not.toHaveProperty("trade_as");
  });

  it("keeps a stock under the desk's minimum price or liquidity out of the candidates", () => {
    const cheap = scan(market({ bars: { ...market().bars, STRONG: barsFrom(trend(1, 0.4)) } }));
    expect(cheap.candidates.map((stock) => stock.symbol)).not.toContain("STRONG"); // $2.80 after 260 days
    const thin = scan(market({ bars: { ...market().bars, UP: barsFrom(trend(100, 0.2), 1000) } }));
    expect(thin.candidates.map((stock) => stock.symbol)).not.toContain("UP"); // about $160,000 a day
    // They still count in the breadth.
    expect(thin.breadth.all.stocks).toBe(6);
  });

  it("filters candidates by region but measures breadth over everything", () => {
    const europe = scan(market({ region: "europe" }));
    expect(europe.candidates.map((stock) => stock.symbol)).toEqual(["EURO"]);
    expect(europe.candidates[0]).toMatchObject({ region: "Europe", country: "Germany" });
    expect(europe.breadth.all.stocks).toBe(6);
    expect(europe.breadth.europe?.stocks).toBe(1);
    expect(scan(market({ region: "us" })).candidates.map((s) => s.symbol)).not.toContain("EURO");
  });

  it("gives stocks with identical moves the same score", () => {
    const twin = market();
    const result = scan({
      ...twin,
      listings: [...twin.listings, listing("TWIN")],
      bars: { ...twin.bars, TWIN: barsFrom(trend(100, 0.2)) },
      limit: 20,
    });
    const scoreOf = (symbol: string) => result.candidates.find((stock) => stock.symbol === symbol)!.score;
    expect(scoreOf("TWIN")).toBe(scoreOf("UP"));
  });

  it("respects the limit", () => {
    expect(scan(market({ limit: 2 })).candidates).toHaveLength(2);
  });

  it("skips a stock with no bars or too few, and says why", () => {
    const result = scan(
      market({
        listings: [...market().listings, listing("GONE"), listing("NEW")],
        bars: { ...market().bars, NEW: barsFrom(trend(20, 0.5, 120)) },
      }),
    );
    expect(result.universe.skipped).toEqual([
      { symbol: "GONE", reason: "no daily bars from the data provider" },
      { symbol: "NEW", reason: "only 120 daily bars, 200 needed" },
    ]);
    expect(result.universe.scanned).toBe(6);
  });

  it("lists holdings with their figures even when they are not candidates", () => {
    const result = scan(market({ held: ["DOWN", "UP"] }));
    expect(result.held.map((stock) => stock.symbol).sort()).toEqual(["DOWN", "UP"]);
    expect(result.held.find((stock) => stock.symbol === "DOWN")!.score).toBeLessThan(
      result.held.find((stock) => stock.symbol === "UP")!.score,
    );
  });

  it("flags an overbought stock and takes ten points off", () => {
    // A climb with no down day has RSI 100. Every bar closes on its high, so it
    // alone is at its 52-week high and tops that rank too.
    const closing = barsFrom(trend(50, 0.4)).map((bar) => ({ ...bar, h: bar.c }));
    const result = scan(market({ bars: { ...market().bars, STRONG: closing } }));
    const strong = result.candidates.find((stock) => stock.symbol === "STRONG")!;
    expect(strong.rsi14).toBe(100);
    expect(strong.from_52w_high_pct).toBe(0);
    expect(strong.flags.some((flag) => flag.startsWith("overbought"))).toBe(true);
    // Top of every rank: 35 + 20 + 30 + 15 - 10 = 90.
    expect(strong.score).toBe(90);
  });

  it("flags a big one-day move", () => {
    const closes = trend(100, 0.2);
    closes[closes.length - 1] = closes.at(-2)! * 0.9;
    const result = scan(market({ bars: { ...market().bars, UP: barsFrom(closes) }, held: ["UP"] }));
    expect(result.held[0]!.flags).toContain("moved -10% on the last day: read the news");
  });

  it("adds today's move when it is given", () => {
    const result = scan(market({ today: { STRONG: 1.234 } }));
    expect(result.candidates.find((stock) => stock.symbol === "STRONG")?.today_pct).toBe(1.23);
    expect(result.candidates.find((stock) => stock.symbol === "UP")).not.toHaveProperty("today_pct");
  });

  it("reads the market: sectors strongest first, breadth, and a regime", () => {
    const result = scan(market());
    expect(result.sectors.map((fund) => fund.symbol)).toEqual(["XLK", "XLF", "XLU", "XLE"]);
    // UP, STRONG, DIP? and EURO are above their 50-day average; DOWN and FLAT are not.
    expect(result.breadth.all.above_sma200_pct).toBe(67); // 4 of 6
    expect(result.market.benchmarks[0]).toMatchObject({ symbol: "SPY", trend: "up" });
    expect(result.as_of).toBe(new Date(START + 259 * DAY).toISOString().slice(0, 10));
    expect(result.market.read.join(" ")).toMatch(/Strongest sectors over 20 days: Technology/);
    expect(result.market.read.join(" ")).toMatch(/Europe \(VGK\)/);
  });

  it("calls the market poor when the index is in a downtrend", () => {
    const result = scan(market({ bars: { ...market().bars, SPY: barsFrom(trend(400, -0.2)) } }));
    expect(result.market.regime).toBe("poor");
    expect(result.market.read.at(-1)).toMatch(/poor for new buys/);
  });

  it("calls the market favourable when the index rises and most stocks take part", () => {
    const bars = { ...market().bars, DOWN: barsFrom(trend(20, 0.1)), FLAT: barsFrom(trend(20, 0.12)) };
    expect(scan(market({ bars })).market.regime).toBe("favourable");
  });

  it("answers without stocks instead of failing", () => {
    const result = scan(market({ listings: [] }));
    expect(result.candidates).toEqual([]);
    expect(result.market.read).toEqual(["No stock could be scanned."]);
  });
});

describe("scan helpers", () => {
  it("percentile runs from 0 for the lowest to 1 for the highest", () => {
    expect(percentile(1, [1, 2, 3, 4, 5])).toBe(0);
    expect(percentile(5, [1, 2, 3, 4, 5])).toBe(1);
    expect(percentile(3, [1, 2, 3, 4, 5])).toBe(0.5);
    expect(percentile(2, [2, 2, 2])).toBe(0.5);
    expect(percentile(7, [7])).toBe(0.5);
  });

  it("readFund reports a fund with too little history without a trend", () => {
    const fund = readFund("NEW", "New fund", barsFrom(trend(10, 0.1, 30)))!;
    expect(fund.vs_sma50_pct).toBeNull();
    expect(fund.trend).toBe("mixed");
    expect(readFund("NONE", "No bars", [])).toBeNull();
  });

  it("smaSeries is null until the period is full, then the running mean", () => {
    expect(smaSeries([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(smaSeries([4, 6], 5)).toEqual([null, null]);
  });
});

describe("universe", () => {
  it("has no duplicate symbol, and no fund among the stocks", () => {
    const symbols = UNIVERSE.map((entry) => entry.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    const funds = new Set([...BENCHMARKS, ...SECTORS].map((fund) => fund.symbol));
    expect(symbols.filter((symbol) => funds.has(symbol))).toEqual([]);
  });

  it("uses tickers the desk's tools accept, and gives every European company a country", () => {
    for (const entry of UNIVERSE) {
      expect(entry.symbol).toMatch(/^[A-Z][A-Z.]{0,5}$/);
      if (entry.region === "Europe") expect(entry.country, entry.symbol).toBeTruthy();
    }
    // European companies listed only in the US stay in the US list.
    expect(UNIVERSE.filter((entry) => entry.region === "Europe").length).toBeGreaterThanOrEqual(5);
  });

  it("lists European companies on their home exchange, each once, with a currency", () => {
    const symbols = EUROPE_HOME.map((entry) => entry.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(symbols.length).toBeGreaterThanOrEqual(300);
    for (const entry of EUROPE_HOME) {
      expect(isEuropeanListing(entry.symbol), entry.symbol).toBe(true);
      expect(entry.currency, entry.symbol).toBeTruthy();
      expect(entry.country, entry.symbol).toBeTruthy();
      if (entry.tradeAs) expect(entry.tradeAs, entry.symbol).toMatch(/^[A-Z][A-Z.]{0,5}$/);
    }
    // A company is in one list only: its US listing is reached through tradeAs.
    const us = new Set(UNIVERSE.map((entry) => entry.symbol));
    expect(EUROPE_HOME.filter((entry) => entry.tradeAs && us.has(entry.tradeAs))).toEqual([]);
    expect(EUROPE_HOME.find((entry) => entry.symbol === "KPN.AS")).toMatchObject({ currency: "EUR", country: "Netherlands" });
  });
});

describe("listings", () => {
  it("tells a European home listing from a US ticker", () => {
    expect(europeanExchange("KPN.AS")?.name).toBe("Euronext Amsterdam");
    expect(europeanExchange("BT-A.LSE")?.currency).toBe("GBX");
    expect(europeanExchange("NOVO-B.CO")?.currency).toBe("DKK");
    expect(isEuropeanListing("BRK.B")).toBe(false);
    expect(isEuropeanListing("NVDA")).toBe(false);
    expect(isKnownTicker("BRK.B")).toBe(true);
    expect(isKnownTicker("KPN.AS")).toBe(true);
    expect(isKnownTicker("kpn.as")).toBe(false);
    expect(isKnownTicker("DROP TABLE")).toBe(false);
  });
});

describe("a European scan", () => {
  it("measures against its own index, keeps trade_as, and skips the dollar liquidity rule", () => {
    const thin = barsFrom(trend(5, 0.3)).map((bar) => ({ ...bar, v: 10 }));
    const result = scan({
      listings: [
        { symbol: "AAA.AS", name: "Triple A", region: "Europe", country: "Netherlands", currency: "EUR" },
        { symbol: "BBB.XETRA", name: "Bee", region: "Europe", country: "Germany", currency: "EUR", tradeAs: "BBB" },
      ],
      benchmarks: [{ symbol: "EXSA.XETRA", name: "STOXX Europe 600" }],
      sectors: [],
      bars: { "AAA.AS": thin, "BBB.XETRA": barsFrom(trend(40, 0.2)), "EXSA.XETRA": barsFrom(trend(50, 0.05)) },
    });
    expect(result.candidates.map((stock) => stock.symbol).sort()).toEqual(["AAA.AS", "BBB.XETRA"]);
    const aaa = result.candidates.find((stock) => stock.symbol === "AAA.AS")!;
    expect(aaa).toMatchObject({ index: "STOXX Europe 600", currency: "EUR", trade_as: null });
    expect(result.candidates.find((stock) => stock.symbol === "BBB.XETRA")!.trade_as).toBe("BBB");
  });
});

describe("EODHD rows", () => {
  it("adjusts every price by the adjusted close and drops today's bar until the close", () => {
    const bars = toBars([
      { date: "2026-12-15", open: 10, high: 12, low: 9, close: 10, adjusted_close: 5, volume: 100 },
      { date: "2026-12-16", open: 5, high: 6, low: 4, close: 5, adjusted_close: 5, volume: 200 },
      { date: "2026-12-17", open: 5, high: 6, low: 4, close: 5.5, adjusted_close: 5.5, volume: 50 },
    ]);
    expect(bars[0]).toMatchObject({ o: 5, h: 6, l: 4.5, c: 5, v: 100 });
    expect(completedEod(bars, new Date("2026-12-17T12:00:00Z")).map((bar) => bar.t.slice(0, 10))).toEqual([
      "2026-12-15",
      "2026-12-16",
    ]);
    expect(completedEod(bars, new Date("2026-12-17T18:00:00Z"))).toHaveLength(3);
  });
});

describe("chart data", () => {
  // 460 bars: a year to draw and the 200 before it that the 200-day average needs.
  const bars = barsFrom(trend(100, 0.2, 460));

  it("returns the range asked for, with averages computed over the full history", () => {
    const chart = buildChart("UP", "UP Inc", bars, "6m");
    expect(chart.points).toHaveLength(126);
    expect(chart.points.at(-1)!.t).toBe(chart.as_of);
    // The first point of the range already has a 200-day average: it uses earlier bars.
    expect(chart.points[0]!.sma200).not.toBeNull();
    expect(buildChart("UP", "UP Inc", bars, "1y").points[0]!.sma200).not.toBeNull();
    const closes = bars.map((bar) => bar.c);
    const mean50 = closes.slice(-50).reduce((sum, close) => sum + close, 0) / 50;
    expect(chart.points.at(-1)!.sma50).toBeCloseTo(mean50, 2);
    expect(buildChart("UP", "UP Inc", bars, "3m").points).toHaveLength(63);
    expect(buildChart("UP", "UP Inc", bars, "1y").points).toHaveLength(252);
  });

  it("leaves an average empty where history is too short", () => {
    const chart = buildChart("NEW", "New Inc", bars.slice(0, 120), "1y");
    expect(chart.points).toHaveLength(120);
    expect(chart.points[48]!.sma50).toBeNull();
    expect(chart.points[49]!.sma50).not.toBeNull();
    expect(chart.points.at(-1)!.sma200).toBeNull();
  });

  it("gives the same last close and changes as the bars", () => {
    const chart = buildChart("UP", "UP Inc", bars, "6m");
    expect(chart.stats.close).toBeCloseTo(bars.at(-1)!.c, 2);
    expect(chart.stats.change_pct.d1).toBeCloseTo(0.2, 2);
    expect(chart.stats.high_52w).toBeCloseTo(bars.at(-1)!.h, 2);
  });
});

describe("displayName", () => {
  it("prefers the scan list's name and trims Alpaca's share-class wording", () => {
    expect(displayName("ASML", "ASML Holding N.V. New York Registry Shares")).toBe("ASML");
    expect(displayName("ZZZZ", "Zed Corp. Class A Common Stock")).toBe("Zed Corp.");
    expect(displayName("YYYY", "Wye Holdings, Inc. Common Stock")).toBe("Wye Holdings, Inc.");
    expect(displayName("XXXX", "Ex plc American Depositary Shares, each representing two shares")).toBe("Ex plc");
    expect(displayName("WWWW", "")).toBe("WWWW");
  });
});

describe("completedBars", () => {
  const bars = [{ t: "2026-12-15T05:00:00Z" }, { t: "2026-12-16T05:00:00Z" }];
  const clock = (is_open: boolean) => ({ is_open, timestamp: "2026-12-16T11:00:00-05:00", next_open: "", next_close: "" });

  it("drops today's bar while the market is open and keeps it after the close", () => {
    expect(completedBars(bars, clock(true))).toEqual([bars[0]]);
    expect(completedBars(bars, clock(false))).toEqual(bars);
    expect(completedBars([bars[0]!], clock(true))).toEqual([bars[0]]);
    expect(completedBars([], clock(true))).toEqual([]);
  });
});

describe("the free European data plan", () => {
  it("scans European companies through their US listings, each once", () => {
    const symbols = [...UNIVERSE, ...EUROPE_US_LISTINGS].map((entry) => entry.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(EUROPE_US_LISTINGS.length).toBeGreaterThanOrEqual(50);
    expect(EUROPE_US_LISTINGS.find((entry) => entry.symbol === "ASML")).toMatchObject({
      name: "ASML",
      region: "Europe",
      country: "Netherlands",
    });
  });

  it("keeps saved prices until an exchange may have closed again", () => {
    const fetched = new Date("2026-12-17T18:00:00Z"); // Thursday, after the close
    expect(newCloseSince(fetched, new Date("2026-12-18T09:00:00Z"))).toBe(false);
    expect(newCloseSince(fetched, new Date("2026-12-18T17:30:00Z"))).toBe(true);
    // Friday evening to Monday morning: no close in between.
    expect(newCloseSince(new Date("2026-12-18T19:00:00Z"), new Date("2026-12-21T08:00:00Z"))).toBe(false);
    // Fetched during the session: that day's close is still to come.
    expect(newCloseSince(new Date("2026-12-17T10:00:00Z"), new Date("2026-12-17T17:01:00Z"))).toBe(true);
  });

  it("counts requests per provider and day, and saves answers", () => {
    const store = new Store(":memory:");
    expect(store.usage("eodhd", "2026-12-17")).toBe(0);
    expect(store.addUsage("eodhd", "2026-12-17", 1)).toBe(1);
    expect(store.addUsage("eodhd", "2026-12-17", 5)).toBe(6);
    expect(store.usage("eodhd", "2026-12-18")).toBe(0);
    store.saveCached("eod:KPN.AS", [{ t: "2026-12-16T00:00:00Z", c: 3.9 }]);
    expect(store.cached("eod:KPN.AS")?.body).toEqual([{ t: "2026-12-16T00:00:00Z", c: 3.9 }]);
    expect(store.cached("eod:NONE")).toBeUndefined();
  });
});

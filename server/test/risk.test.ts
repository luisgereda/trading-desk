import { describe, expect, it } from "vitest";
import { RISK } from "../src/risk/config.js";
import { assess, type HeldPosition, type RiskInput, type RiskVerdict } from "../src/risk/rules.js";

/** A $100,000 account, all limits satisfied: buying 4% of a $100 stock is 40 shares. */
const base = (overrides: Partial<RiskInput> = {}): RiskInput => ({
  symbol: "NEW",
  side: "buy",
  targetPct: 4,
  price: 100,
  account: { equity: 100_000, lastEquity: 100_000, cash: 50_000 },
  positions: [],
  sector: "Technology",
  avgDollarVolume: 50_000_000,
  daysToEarnings: 30,
  correlations: {},
  marketOpen: true,
  tradingHalted: false,
  ...overrides,
});

const holding = (symbol: string, weightPct: number, sector = "Energy"): HeldPosition => ({
  symbol,
  qty: weightPct * 10,
  marketValue: weightPct * 1000,
  sector,
});

const statusOf = (verdict: RiskVerdict, rule: string) =>
  verdict.checks.find((check) => check.rule === rule)?.status;

describe("a buy within every limit", () => {
  it("is approved at the full size", () => {
    const verdict = assess(base());
    expect(verdict.outcome).toBe("approved");
    expect(verdict.qty).toBe(40);
    expect(verdict.notional).toBe(4000);
    expect(verdict.resultingPct).toBe(4);
    expect(verdict.checks.every((check) => check.status === "pass")).toBe(true);
  });

  it("tops an existing holding up to the target, not past it", () => {
    const verdict = assess(base({ symbol: "HELD", targetPct: 5, positions: [holding("HELD", 2, "Technology")] }));
    expect(verdict.outcome).toBe("approved");
    expect(verdict.qty).toBe(30);
    expect(verdict.resultingPct).toBe(5);
  });
});

describe("rules that veto any order", () => {
  it("kill switch", () => {
    const verdict = assess(base({ tradingHalted: true }));
    expect(verdict.outcome).toBe("vetoed");
    expect(verdict.qty).toBe(0);
    expect(statusOf(verdict, "kill_switch")).toBe("fail");
  });

  it("market closed", () => {
    const verdict = assess(base({ marketOpen: false }));
    expect(verdict.outcome).toBe("vetoed");
    expect(statusOf(verdict, "market_hours")).toBe("fail");
  });

  it.each([
    ["no price", { price: 0 }],
    ["no equity", { account: { equity: 0, lastEquity: 0, cash: 0 } }],
    ["negative target", { targetPct: -1 }],
    ["target not a number", { targetPct: Number.NaN }],
  ])("unusable inputs: %s", (_name, overrides) => {
    const verdict = assess(base(overrides));
    expect(verdict.outcome).toBe("vetoed");
    expect(statusOf(verdict, "inputs")).toBe("fail");
  });
});

describe("rules that veto a buy", () => {
  it("daily drawdown at the limit vetoes, just inside it passes", () => {
    const down = (equity: number) =>
      assess(base({ account: { equity, lastEquity: 100_000, cash: 50_000 } }));
    expect(down(98_000).outcome).toBe("vetoed"); // exactly -2%
    expect(statusOf(down(98_000), "daily_drawdown")).toBe("fail");
    expect(statusOf(down(98_100), "daily_drawdown")).toBe("pass"); // -1.9%
  });

  it("minimum price", () => {
    expect(statusOf(assess(base({ price: 4.99 })), "min_price")).toBe("fail");
    expect(statusOf(assess(base({ price: 5 })), "min_price")).toBe("pass");
  });

  it("liquidity: too thin or unknown both veto", () => {
    expect(assess(base({ avgDollarVolume: 1_000_000 })).outcome).toBe("vetoed");
    expect(assess(base({ avgDollarVolume: null })).outcome).toBe("vetoed");
    expect(statusOf(assess(base({ avgDollarVolume: 5_000_000 })), "liquidity")).toBe("pass");
  });

  it("earnings blackout covers today through the limit, not after or before", () => {
    expect(assess(base({ daysToEarnings: 0 })).outcome).toBe("vetoed");
    expect(assess(base({ daysToEarnings: 3 })).outcome).toBe("vetoed");
    expect(assess(base({ daysToEarnings: 4 })).outcome).toBe("approved");
    expect(assess(base({ daysToEarnings: -1 })).outcome).toBe("approved");
  });

  it("unknown earnings date warns by default and vetoes when the date is required", () => {
    const lenient = assess(base({ daysToEarnings: null }));
    expect(lenient.outcome).toBe("approved");
    expect(statusOf(lenient, "earnings_blackout")).toBe("warn");
    const strict = assess(base({ daysToEarnings: null }), { ...RISK, requireEarningsDate: true });
    expect(strict.outcome).toBe("vetoed");
  });

  it("maximum open positions blocks a new name but not a top-up", () => {
    const full = Array.from({ length: 15 }, (_, i) => holding(`H${i}`, 1));
    expect(statusOf(assess(base({ positions: full })), "max_open_positions")).toBe("fail");
    expect(statusOf(assess(base({ symbol: "H0", positions: full })), "max_open_positions")).toBe("pass");
    expect(statusOf(assess(base({ positions: full.slice(1) })), "max_open_positions")).toBe("pass");
  });
});

describe("caps that reduce a buy", () => {
  it("position limit cuts 12% to 5%", () => {
    const verdict = assess(base({ targetPct: 12 }));
    expect(verdict.outcome).toBe("reduced");
    expect(verdict.qty).toBe(50);
    expect(verdict.resultingPct).toBe(5);
    expect(statusOf(verdict, "max_position")).toBe("reduce");
  });

  it("sector limit cuts the size to the room left", () => {
    const positions = [holding("T1", 13, "Technology"), holding("T2", 10, "Technology")];
    const verdict = assess(base({ positions })); // 23% held, room for 2%
    expect(verdict.outcome).toBe("reduced");
    expect(verdict.qty).toBe(20);
    expect(statusOf(verdict, "max_sector")).toBe("reduce");
  });

  it("sector limit vetoes when the sector is already full, and ignores other sectors", () => {
    const full = [holding("T1", 13, "Technology"), holding("T2", 12, "Technology")];
    expect(assess(base({ positions: full })).outcome).toBe("vetoed");
    const elsewhere = [holding("E1", 13), holding("E2", 12)];
    expect(assess(base({ positions: elsewhere })).outcome).toBe("approved");
  });

  it("unknown sector is a warning, not a pass", () => {
    const verdict = assess(base({ sector: null }));
    expect(verdict.outcome).toBe("approved");
    expect(statusOf(verdict, "max_sector")).toBe("warn");
  });

  it("correlation limit counts holdings at 0.8 or above as the same bet", () => {
    const positions = [holding("AAA", 8), holding("BBB", 8)];
    const tight = assess(base({ positions, correlations: { AAA: 0.9, BBB: 0.5 } }));
    expect(tight.outcome).toBe("reduced"); // 8% correlated, room for 2%
    expect(tight.qty).toBe(20);
    const loose = assess(base({ positions, correlations: { AAA: 0.79, BBB: 0.5 } }));
    expect(loose.outcome).toBe("approved");
    const both = assess(base({ positions, correlations: { AAA: 0.8, BBB: 0.95 } }));
    expect(both.outcome).toBe("vetoed"); // 16% correlated already
  });

  it("unknown correlations are a warning", () => {
    const verdict = assess(base({ correlations: undefined }));
    expect(verdict.outcome).toBe("approved");
    expect(statusOf(verdict, "correlation")).toBe("warn");
  });

  it("cash limit: no margin", () => {
    const short = assess(base({ account: { equity: 100_000, lastEquity: 100_000, cash: 1_500 } }));
    expect(short.outcome).toBe("reduced");
    expect(short.qty).toBe(15);
    const none = assess(base({ account: { equity: 100_000, lastEquity: 100_000, cash: 50 } }));
    expect(none.outcome).toBe("vetoed");
    const negative = assess(base({ account: { equity: 100_000, lastEquity: 100_000, cash: -500 } }));
    expect(negative.outcome).toBe("vetoed");
  });

  it("a holding already at the limit cannot be added to", () => {
    const verdict = assess(base({ symbol: "HELD", targetPct: 8, positions: [holding("HELD", 5, "Technology")] }));
    expect(verdict.outcome).toBe("vetoed");
    expect(verdict.qty).toBe(0);
    expect(statusOf(verdict, "size")).toBe("fail");
  });

  it("a veto wins over a reduction", () => {
    const verdict = assess(base({ targetPct: 12, daysToEarnings: 1 }));
    expect(statusOf(verdict, "max_position")).toBe("reduce");
    expect(verdict.outcome).toBe("vetoed");
    expect(verdict.qty).toBe(0);
    expect(verdict.notional).toBe(0);
  });
});

describe("sells", () => {
  const held = [{ symbol: "HELD", qty: 30, marketValue: 3000, sector: "Technology" }];
  const sell = (overrides: Partial<RiskInput> = {}) =>
    assess(base({ symbol: "HELD", side: "sell", targetPct: 0, positions: held, ...overrides }));

  it("closes the whole position at target 0", () => {
    const verdict = sell();
    expect(verdict.outcome).toBe("approved");
    expect(verdict.qty).toBe(30);
    expect(verdict.resultingPct).toBe(0);
  });

  it("sells down to a lower target", () => {
    const verdict = sell({ targetPct: 1 });
    expect(verdict.qty).toBe(20);
    expect(verdict.resultingPct).toBe(1);
  });

  it("never shorts: nothing held, nothing sold", () => {
    const verdict = sell({ positions: [] });
    expect(verdict.outcome).toBe("vetoed");
    expect(statusOf(verdict, "long_only")).toBe("fail");
  });

  it("refuses a target that is not below the current weight", () => {
    expect(sell({ targetPct: 3 }).outcome).toBe("vetoed");
    expect(sell({ targetPct: 4 }).outcome).toBe("vetoed");
  });

  it("is still stopped by the kill switch and a closed market", () => {
    expect(sell({ tradingHalted: true }).outcome).toBe("vetoed");
    expect(sell({ marketOpen: false }).outcome).toBe("vetoed");
  });

  it("is not blocked by the buy-only rules", () => {
    const verdict = sell({
      account: { equity: 90_000, lastEquity: 100_000, cash: 0 }, // -10% on the day
      daysToEarnings: 1,
      avgDollarVolume: null,
      price: 2,
    });
    expect(verdict.outcome).toBe("approved");
    expect(verdict.qty).toBe(30);
  });
});

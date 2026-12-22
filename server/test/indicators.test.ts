import { describe, expect, it } from "vitest";
import {
  atr,
  changePct,
  ema,
  emaSeries,
  macd,
  rsi,
  sma,
  swingLevels,
  volumeRatio,
  type Bar,
} from "../src/technical/indicators.js";
import { technicalReport } from "../src/technical/report.js";

const bar = (c: number, extra: Partial<Bar> = {}): Bar => ({
  t: "2026-01-02T05:00:00Z",
  o: c,
  h: c + 1,
  l: c - 1,
  c,
  v: 1000,
  ...extra,
});

describe("sma", () => {
  it("averages the last period values", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4);
  });
  it("is null with too few values", () => {
    expect(sma([1, 2], 3)).toBeNull();
  });
});

describe("ema", () => {
  it("seeds with the simple average, then weights by 2/(period+1)", () => {
    // seed (1+2+3)/3 = 2; k = 0.5; 4*0.5 + 2*0.5 = 3; 5*0.5 + 3*0.5 = 4
    expect(emaSeries([1, 2, 3, 4, 5], 3)).toEqual([2, 3, 4]);
    expect(ema([1, 2, 3, 4, 5], 3)).toBe(4);
  });
  it("is null with too few values", () => {
    expect(ema([1, 2], 3)).toBeNull();
  });
});

describe("rsi", () => {
  it("matches Wilder's worked example", () => {
    // Gains sum 3.34, losses sum 1.40 over 14 changes:
    // RS = 0.23857 / 0.1 = 2.3857, RSI = 100 - 100 / 3.3857 = 70.46
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03,
      45.61, 46.28, 46.28,
    ];
    expect(rsi(closes)).toBeCloseTo(70.464, 2);
  });
  it("smooths the next value by (prev * 13 + current) / 14", () => {
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03,
      45.61, 46.28, 46.28, 46.0,
    ];
    // avgGain = 0.23857 * 13 / 14 = 0.22153; avgLoss = (0.1 * 13 + 0.28) / 14 = 0.11286
    // RSI = 100 - 100 / (1 + 1.96292) = 66.25
    expect(rsi(closes)).toBeCloseTo(66.25, 2);
  });
  it("is 100 when every change is a gain and 0 when every change is a loss", () => {
    const up = Array.from({ length: 20 }, (_, i) => 10 + i);
    expect(rsi(up)).toBe(100);
    expect(rsi([...up].reverse())).toBe(0);
  });
  it("is 50 for a flat series and null with too few values", () => {
    expect(rsi(Array(20).fill(10))).toBe(50);
    expect(rsi([1, 2, 3])).toBeNull();
  });
});

describe("macd", () => {
  it("is zero everywhere for a flat series", () => {
    const flat = macd(Array(60).fill(100))!;
    expect(flat.line).toBeCloseTo(0, 10);
    expect(flat.signal).toBeCloseTo(0, 10);
    expect(flat.histogram).toBeCloseTo(0, 10);
  });
  it("is the fast EMA minus the slow EMA, and positive in a steady rise", () => {
    const rising = Array.from({ length: 80 }, (_, i) => 100 + i);
    const result = macd(rising)!;
    expect(result.line).toBeCloseTo(ema(rising, 12)! - ema(rising, 26)!, 10);
    expect(result.line).toBeGreaterThan(0);
    expect(result.histogram).toBeCloseTo(result.line - result.signal, 10);
  });
  it("needs slow + signal - 1 closes", () => {
    expect(macd(Array(33).fill(1))).toBeNull();
    expect(macd(Array(34).fill(1))).not.toBeNull();
  });
});

describe("atr", () => {
  it("equals the bar range when ranges are constant and there are no gaps", () => {
    const bars = Array.from({ length: 30 }, () => bar(100)); // high-low = 2
    expect(atr(bars)).toBe(2);
  });
  it("uses the gap from the previous close when it is larger than the range", () => {
    // 15 bars at 100 (range 2), then one that gaps to 110: true range = 111 - 100 = 11
    const bars = [...Array.from({ length: 15 }, () => bar(100)), bar(110)];
    // first ATR = 2 over 14 ranges; next = (2 * 13 + 11) / 14
    expect(atr(bars)).toBeCloseTo((2 * 13 + 11) / 14, 10);
  });
  it("is null with too few bars", () => {
    expect(atr([bar(1), bar(2)])).toBeNull();
  });
});

describe("volumeRatio", () => {
  it("compares the last bar with the 20 before it", () => {
    const bars = [...Array.from({ length: 20 }, () => bar(100)), bar(100, { v: 3000 })];
    expect(volumeRatio(bars)).toBe(3);
  });
});

describe("swingLevels", () => {
  it("finds the swing low below and the swing high above the last close", () => {
    const closes = [100, 101, 102, 103, 104, 110, 104, 103, 102, 101, 95, 101, 102, 103, 104, 103, 102, 103];
    const levels = swingLevels(closes.map((c) => bar(c)));
    expect(levels.support).toEqual([94]); // low of the 95 bar
    expect(levels.resistance[0]).toBe(105); // high of the nearer 104 swing
    expect(levels.resistance).toContain(111); // high of the 110 bar
  });
});

describe("changePct", () => {
  it("is the percent move over the given number of bars", () => {
    expect(changePct([100, 105, 110], 2)).toBeCloseTo(10, 10);
    expect(changePct([100], 1)).toBeNull();
  });
});

describe("technicalReport", () => {
  it("reads a steady rise as an overbought uptrend", () => {
    const bars = Array.from({ length: 260 }, (_, i) =>
      bar(100 + i, { t: `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-01T05:00:00Z` }),
    );
    const report = technicalReport("TEST", bars);
    expect(report.close).toBe(359);
    expect(report.trend.sma20).toBe(349.5); // mean of 340..359
    expect(report.momentum.rsi14).toBe(100);
    expect(report.levels.high_52w).toBe(360);
    expect(report.read[0]).toMatch(/^Uptrend/);
    expect(report.read).toContain("RSI 100: overbought.");
  });
  it("says so when there is too little history for the 200-day average", () => {
    const report = technicalReport("NEW", Array.from({ length: 30 }, (_, i) => bar(50 + i)));
    expect(report.trend.sma200).toBeNull();
    expect(report.read[0]).toMatch(/Too little history/);
  });
});

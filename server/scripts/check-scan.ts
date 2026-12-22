/**
 * Runs the market scan on live data and prints it in short form. No model, no order.
 *
 *   npm run check:scan            # all regions
 *   npm run check:scan -- europe
 */
import { chartData, marketScan } from "../src/market/service.js";

const region = (process.argv[2] ?? "all") as "all" | "us" | "europe";
const started = Date.now();
const result = await marketScan({ region, limit: 10 });
console.log(`scan took ${((Date.now() - started) / 1000).toFixed(1)}s, as of ${result.as_of}, regime: ${result.market.regime}`);
for (const line of result.market.read) console.log(" -", line);
console.log("universe:", { ...result.universe, skipped: result.universe.skipped.map((s) => `${s.symbol} (${s.reason})`) });
console.log("breadth:", result.breadth);
console.log("sectors:", result.sectors.map((s) => `${s.name} ${s.change_pct.d20}%`).join(" | "));
console.table(
  result.candidates.map((c) => ({
    symbol: c.symbol,
    name: c.name.slice(0, 22),
    region: c.country ?? c.region,
    setup: c.setup,
    score: c.score,
    d20: c.change_pct.d20,
    d60: c.change_pct.d60,
    vsSP: c.vs_index_60d,
    rsi: c.rsi14,
    fromHigh: c.from_52w_high_pct,
    today: c.today_pct,
    flags: c.flags.join("; ").slice(0, 40),
  })),
);
console.log("result size:", JSON.stringify(result).length, "bytes");
const again = Date.now();
await marketScan({ region, limit: 10 });
console.log(`second scan (cached bars) took ${((Date.now() - again) / 1000).toFixed(1)}s`);
const chart = await chartData("ASML", "6m");
console.log("chart ASML:", chart.name, chart.points.length, "points", chart.points[0], chart.stats);

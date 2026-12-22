/**
 * Runs the risk rules on real account and market data and prints the verdict.
 * It sends no order: propose never does, and the proposals go to a throwaway
 * in-memory database (DESK_DB=:memory:).
 *
 *   npm run check:propose -- AAPL 4
 */
import { barsFeed } from "../src/broker/alpaca.js";
import { tradeDeps } from "../src/trade/deps.js";
import { gatherRiskInput, propose } from "../src/trade/service.js";

if (process.env.DESK_DB !== ":memory:") {
  throw new Error("Run this through `npm run check:propose`, which keeps it off the real database.");
}
const symbol = (process.argv[2] ?? "AAPL").toUpperCase();
const targetPct = Number(process.argv[3] ?? 4);

try {
  const input = await gatherRiskInput(tradeDeps, { symbol, side: "buy", targetPct });
  console.log("risk inputs:", {
    price: input.price,
    sector: input.sector,
    avgDollarVolume: input.avgDollarVolume && Math.round(input.avgDollarVolume),
    daysToEarnings: input.daysToEarnings,
    correlations: input.correlations,
    marketOpen: input.marketOpen,
    barsFeed,
  });
  const result = await propose(tradeDeps, { symbol, side: "buy", targetPct, thesis: "Data check, not a trade." });
  console.log(JSON.stringify({ ...result, proposal_id: "(not kept)" }, null, 2));
} catch (error) {
  console.log("refused:", error instanceof Error ? error.message : error);
}

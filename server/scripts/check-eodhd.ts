/**
 * Checks the EODHD key and the European list.
 *
 *   npm run check:eodhd            two requests: KPN's prices and a search for Acomo
 *   npm run check:eodhd -- --all   every listing in EUROPE_HOME once (about 390 requests:
 *                                  paid plan only)
 *
 * Requests count against the same daily allowance as the desk, and answers are saved
 * in the desk's database, so the desk does not ask for them again today.
 */
import { config } from "../src/config.js";
import { getEodBars, getEodBarsFor, getEodhdNews, requestsLeftToday, searchListings, useStore } from "../src/data/eodhd.js";
import { store } from "../src/trade/deps.js";
import { EUROPE_BENCHMARK, EUROPE_HOME } from "../src/market/universe.js";

useStore(store);

const all = process.argv.includes("--all");

const kpn = await getEodBars("KPN.AS", 420);
console.log(`KPN.AS: ${kpn.length} daily bars, last ${kpn.at(-1)?.t.slice(0, 10)} close ${kpn.at(-1)?.c.toFixed(3)} EUR`);

const found = await searchListings("Acomo");
console.log("search 'Acomo':", found.map((entry) => `${entry.ticker} (${entry.exchange}, ${entry.currency})`).join("; ") || "nothing");

if (config.eodhdPlan === "paid") {
  try {
    const news = await getEodhdNews("KPN.AS", 14, 5);
    console.log(`news KPN.AS, 14 days: ${news.length} items${news[0] ? `, latest "${news[0].headline}"` : ""}`);
  } catch (error) {
    console.log("news KPN.AS:", error instanceof Error ? error.message : error);
  }
}
console.log(`EODHD requests left today: ${requestsLeftToday()} of ${config.eodhdDailyCalls} (plan: ${config.eodhdPlan})`);

if (all && config.eodhdPlan !== "paid") {
  console.log("--all reads about 390 listings: it needs EODHD_PLAN=paid.");
} else if (all) {
  const symbols = [...EUROPE_HOME.map((listing) => listing.symbol), EUROPE_BENCHMARK.symbol];
  const started = Date.now();
  const { bars, failed } = await getEodBarsFor(symbols, 420);
  const short = Object.entries(bars).filter(([, series]) => series.length < 200);
  console.log(`\n${symbols.length} listings read in ${((Date.now() - started) / 1000).toFixed(0)} s.`);
  console.log(`failed (${failed.length}):`, failed.map((entry) => `${entry.symbol}: ${entry.reason}`));
  console.log(`under 200 bars (${short.length}):`, short.map(([symbol, series]) => `${symbol}: ${series.length}`));
  const stale = Object.entries(bars).filter(([, series]) => {
    const last = series.at(-1)?.t.slice(0, 10) ?? "";
    return last < new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  });
  console.log(`no price in the last 7 days (${stale.length}):`, stale.map(([symbol, series]) => `${symbol}: ${series.at(-1)?.t.slice(0, 10)}`));
}

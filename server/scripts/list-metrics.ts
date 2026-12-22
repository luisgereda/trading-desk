/** Prints Finnhub's metric names and values for one symbol. Prints no key. */
import { config } from "../src/config.js";
const symbol = (process.argv[2] ?? "NVDA").toUpperCase();
const url = new URL("/api/v1/stock/metric", "https://finnhub.io");
url.searchParams.set("symbol", symbol);
url.searchParams.set("metric", "all");
const response = await fetch(url, { headers: { "X-Finnhub-Token": config.finnhubKey } });
const data = (await response.json()) as { metric: Record<string, unknown>; series?: Record<string, Record<string, unknown[]>> };
console.log(Object.entries(data.metric).map(([key, value]) => `${key}=${value}`).join("  "));
console.log("\nSERIES:", Object.entries(data.series ?? {}).map(([period, series]) => `${period}: ${Object.keys(series).join(",")}`).join(" || "));

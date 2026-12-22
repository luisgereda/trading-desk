/**
 * Checks that the data providers answer with the keys in .env, and prints the
 * shape of what they return. Prints no key and no secret.
 *
 *   npm --prefix server run check:data -- NVDA
 */
import { getAccount, getClock, getDailyBars, getNews } from "../src/broker/alpaca.js";
import { config } from "../src/config.js";

const symbol = (process.argv[2] ?? "NVDA").toUpperCase();

async function step(name: string, run: () => Promise<string>): Promise<void> {
  try {
    console.log(`ok    ${name}: ${await run()}`);
  } catch (error) {
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function finnhub(path: string, query: Record<string, string>): Promise<unknown> {
  const url = new URL(path, "https://finnhub.io");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    headers: { "X-Finnhub-Token": config.finnhubKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Finnhub answered ${response.status} for ${path}`);
  return response.json();
}

const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

console.log(`Checking data for ${symbol} (broker: ${config.alpaca.tradingUrl}, feed: ${config.alpaca.feed})\n`);

await step("alpaca account", async () => {
  const account = await getAccount();
  return `status ${account.status}, equity ${account.equity}, cash ${account.cash}`;
});

await step("alpaca clock", async () => {
  const clock = await getClock();
  return `market ${clock.is_open ? "open" : "closed"}, next open ${clock.next_open}`;
});

await step("alpaca daily bars", async () => {
  const bars = await getDailyBars(symbol);
  const last = bars.at(-1);
  return `${bars.length} bars, ${bars[0]?.t.slice(0, 10)} to ${last?.t.slice(0, 10)}, last close ${last?.c}, last volume ${last?.v}`;
});

await step("alpaca news", async () => {
  const items = await getNews(symbol, 7, 20);
  const first = items[0];
  return `${items.length} items in 7 days${first ? `; newest ${first.created_at} [${first.source}] ${first.headline.slice(0, 70)}` : ""}`;
});

await step("finnhub profile", async () => {
  const profile = (await finnhub("/api/v1/stock/profile2", { symbol })) as Record<string, unknown>;
  return `keys ${Object.keys(profile).join(", ")}; industry ${String(profile.finnhubIndustry)}`;
});

await step("finnhub earnings calendar", async () => {
  const data = (await finnhub("/api/v1/calendar/earnings", {
    symbol,
    from: day(-100),
    to: day(120),
  })) as { earningsCalendar?: Record<string, unknown>[] };
  const rows = data.earningsCalendar ?? [];
  return `${rows.length} rows; keys ${Object.keys(rows[0] ?? {}).join(", ")}; dates ${rows.map((row) => row.date).join(", ")}`;
});

await step("finnhub basic financials", async () => {
  const data = (await finnhub("/api/v1/stock/metric", { symbol, metric: "all" })) as {
    metric?: Record<string, unknown>;
    series?: Record<string, unknown>;
  };
  const metric = data.metric ?? {};
  const size = JSON.stringify(data).length;
  return `${Object.keys(metric).length} metrics, response ${Math.round(size / 1024)} KiB; sample keys ${Object.keys(metric).slice(0, 40).join(", ")}`;
});

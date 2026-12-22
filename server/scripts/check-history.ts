// What Alpaca's portfolio history answers for each range the account panel offers.
import { config } from "../src/config.js";

const { keyId, secretKey } = config.alpaca;
const get = async (path: string, query: Record<string, string>) => {
  const url = new URL(path, config.alpaca.tradingUrl);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const r = await fetch(url, {
    headers: { "APCA-API-KEY-ID": keyId!, "APCA-API-SECRET-KEY": secretKey! },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const account = await get("/v2/account", {});
console.log("created_at", (account.body as { created_at?: string }).created_at);
for (const q of <Record<string, string>[]>[
  { period: "1D", timeframe: "5Min" },
  { period: "1W", timeframe: "1H" },
  { period: "1M", timeframe: "1D" },
  { period: "1A", timeframe: "1D" },
  {
    start: (account.body as { created_at: string }).created_at.slice(0, 10),
    timeframe: "1D",
  },
]) {
  const { status, body } = await get("/v2/account/portfolio/history", {
    ...q,
    intraday_reporting: "market_hours",
  });
  const b = body as Record<string, unknown> & {
    timestamp?: number[];
    equity?: (number | null)[];
  };
  console.log(
    JSON.stringify(q),
    status,
    b?.timestamp?.length,
    "first",
    b?.timestamp?.[0] && new Date(b.timestamp[0] * 1000).toISOString(),
    "last",
    b?.timestamp?.at(-1) && new Date(b.timestamp.at(-1)! * 1000).toISOString(),
    "eq",
    JSON.stringify(b?.equity?.slice(0, 3)),
    JSON.stringify(b?.equity?.slice(-3)),
    "base",
    b?.base_value,
    b?.timeframe,
    status !== 200 ? JSON.stringify(body) : "",
  );
}
const clock = await get("/v2/clock", {});
console.log(JSON.stringify(clock.body));

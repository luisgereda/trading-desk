/** What the two data plans cover beyond single US stocks. Prints no key. */
import { config } from "../src/config.js";

const alpacaHeaders = {
  "APCA-API-KEY-ID": config.alpaca.keyId,
  "APCA-API-SECRET-KEY": config.alpaca.secretKey,
};
async function get(url: string, headers: Record<string, string>): Promise<{ status: number; body: any }> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  let body: any = text.slice(0, 200);
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: response.status, body };
}
const alpaca = (path: string) => get(`${config.alpaca.tradingUrl}${path}`, alpacaHeaders);
const data = (path: string) => get(`${config.alpaca.dataUrl}${path}`, alpacaHeaders);
const finnhub = (path: string) => get(`https://finnhub.io/api/v1${path}`, { "X-Finnhub-Token": config.finnhubKey });

console.log("== European companies listed in the US (Alpaca assets) ==");
const adrs = ["ASML", "SAP", "NVO", "AZN", "SHEL", "TTE", "UL", "NVS", "HSBC", "SNY", "GSK", "DEO", "BP", "STM", "ING", "SPOT", "ARM", "RACE", "SAN", "BBVA", "DB", "UBS", "NOK", "ERIC", "PHG", "RIO", "BTI", "RELX", "NGG", "E", "EQNR", "STLA", "LIN", "ACN", "CRH", "TEVA", "BUD", "ABBNY", "SIEGY", "LVMUY", "NSRGY", "RHHBY", "ADDYY", "DTEGY", "BAYRY", "AIQUY", "LRLCY", "IDEXY", "ALIZY", "BNPQY"];
const rows: string[] = [];
for (const symbol of adrs) {
  const { status, body } = await alpaca(`/v2/assets/${symbol}`);
  rows.push(`${symbol}:${status === 200 ? `${body.exchange}${body.tradable ? "" : " NOT-TRADABLE"}` : status}`);
}
console.log(rows.join("  "));

console.log("\n== Direct European listings at Alpaca ==");
for (const symbol of ["SAP.DE", "ASML.AS", "MC.PA", "SHEL.L"]) {
  const { status } = await alpaca(`/v2/assets/${encodeURIComponent(symbol)}`);
  console.log(symbol, status);
}

console.log("\n== Finnhub on a US-listed European company and on direct listings ==");
for (const symbol of ["ASML", "NVO", "SAP.DE", "ASML.AS", "MC.PA", "SHEL.L"]) {
  const profile = await finnhub(`/stock/profile2?symbol=${encodeURIComponent(symbol)}`);
  const metric = await finnhub(`/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`);
  const quote = await finnhub(`/quote?symbol=${encodeURIComponent(symbol)}`);
  const candles = await finnhub(`/stock/candle?symbol=${encodeURIComponent(symbol)}&resolution=D&from=${Math.floor(Date.now() / 1000) - 30 * 86400}&to=${Math.floor(Date.now() / 1000)}`);
  console.log(
    symbol.padEnd(8),
    "profile", profile.status, profile.body?.name ? `(${profile.body.name}, ${profile.body.country}, ${profile.body.currency})` : JSON.stringify(profile.body).slice(0, 80),
    "| metrics", metric.status, Object.keys(metric.body?.metric ?? {}).length,
    "| quote", quote.status, quote.body?.c ?? JSON.stringify(quote.body).slice(0, 60),
    "| candles", candles.status, typeof candles.body === "object" ? (candles.body.s ?? JSON.stringify(candles.body).slice(0, 60)) : candles.body,
  );
}

console.log("\n== Alpaca market-wide endpoints ==");
const actives = await data("/v1beta1/screener/stocks/most-actives?by=volume&top=10");
console.log("most-actives", actives.status, actives.status === 200 ? actives.body.most_actives?.map((a: any) => a.symbol).join(",") : JSON.stringify(actives.body).slice(0, 120));
const movers = await data("/v1beta1/screener/stocks/movers?top=5");
console.log("movers", movers.status, movers.status === 200 ? `gainers ${movers.body.gainers?.map((a: any) => `${a.symbol} ${a.percent_change}%`).join(",")}` : JSON.stringify(movers.body).slice(0, 120));
for (const feed of ["iex", "sip", "delayed_sip"]) {
  const snaps = await data(`/v2/stocks/snapshots?symbols=AAPL,ASML,SPY&feed=${feed}`);
  const aapl = snaps.body?.AAPL;
  console.log(`snapshots feed=${feed}`, snaps.status, aapl ? `AAPL last ${aapl.latestTrade?.p} at ${aapl.latestTrade?.t}, day c ${aapl.dailyBar?.c}, prev c ${aapl.prevDailyBar?.c}` : JSON.stringify(snaps.body).slice(0, 140));
}
const many = await data(`/v2/stocks/bars?symbols=SPY,QQQ,IWM,VGK,FEZ,EZU,XLK,XLF,XLE,XLV,XLY,XLP,XLI,XLU,XLB,XLRE,XLC&timeframe=1Day&start=${new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10)}&feed=sip&limit=1000`);
console.log("index and sector ETFs bars", many.status, many.status === 200 ? Object.keys(many.body.bars).length + " symbols" : JSON.stringify(many.body).slice(0, 120));

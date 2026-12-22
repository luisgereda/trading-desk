/** Compares the iex and sip feeds for completed daily bars. Prints no key. */
import { config } from "../src/config.js";

const symbol = (process.argv[2] ?? "NVDA").toUpperCase();
const start = new Date(Date.now() - 12 * 86_400_000).toISOString().slice(0, 10);
const end = new Date(Date.now() - 20 * 60_000).toISOString();

for (const feed of ["iex", "sip"]) {
  for (const withEnd of [false, true]) {
    const url = new URL(`/v2/stocks/${symbol}/bars`, config.alpaca.dataUrl);
    url.searchParams.set("timeframe", "1Day");
    url.searchParams.set("start", start);
    if (withEnd) url.searchParams.set("end", end);
    url.searchParams.set("feed", feed);
    url.searchParams.set("adjustment", "split");
    const response = await fetch(url, {
      headers: {
        "APCA-API-KEY-ID": config.alpaca.keyId,
        "APCA-API-SECRET-KEY": config.alpaca.secretKey,
      },
    });
    const body = (await response.json()) as { bars?: { t: string; v: number; c: number }[]; message?: string };
    const bars = body.bars ?? [];
    console.log(
      `${feed} ${withEnd ? "end=20min ago" : "no end      "}: ${response.status} ${body.message ?? ""} ` +
        bars.slice(-4).map((bar) => `${bar.t.slice(5, 10)} v=${bar.v} c=${bar.c}`).join(" | "),
    );
  }
}

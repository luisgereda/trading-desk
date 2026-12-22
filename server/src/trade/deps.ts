import { fileURLToPath } from "node:url";
import * as alpaca from "../broker/alpaca.js";
import { config } from "../config.js";
import * as finnhub from "../data/finnhub.js";
import { Store } from "../db/store.js";
import type { TradeDeps } from "./service.js";

/** One SQLite file beside the server, ignored by git. DESK_DB points it elsewhere. */
export const store = new Store(
  process.env.DESK_DB || fileURLToPath(new URL("../../data/desk.sqlite", import.meta.url)),
);

/** The live wiring: the paper broker, Finnhub, the store and the kill switch. */
export const tradeDeps: TradeDeps = {
  store,
  now: () => new Date(),
  halted: () => config.tradingHalted,
  broker: alpaca,
  data: finnhub,
};

/**
 * Two kinds of ticker reach the desk.
 *
 * - A US listing, such as NVDA or BRK.B: Alpaca serves its prices and can trade it.
 * - A European home listing, written the EODHD way as CODE.EXCHANGE, such as
 *   KPN.AS or SAP.XETRA: EODHD serves its daily prices, in the local currency.
 *   The desk analyses it, but the paper broker cannot trade it.
 */

export interface Exchange {
  /** EODHD's code, the part after the dot. */
  code: string;
  name: string;
  country: string;
  /** The currency its prices are quoted in. London quotes most shares in pence (GBX). */
  currency: string;
}

export const EUROPEAN_EXCHANGES: readonly Exchange[] = [
  { code: "AS", name: "Euronext Amsterdam", country: "Netherlands", currency: "EUR" },
  { code: "PA", name: "Euronext Paris", country: "France", currency: "EUR" },
  { code: "BR", name: "Euronext Brussels", country: "Belgium", currency: "EUR" },
  { code: "LS", name: "Euronext Lisbon", country: "Portugal", currency: "EUR" },
  { code: "IR", name: "Euronext Dublin", country: "Ireland", currency: "EUR" },
  { code: "XETRA", name: "Xetra (Frankfurt)", country: "Germany", currency: "EUR" },
  { code: "F", name: "Frankfurt", country: "Germany", currency: "EUR" },
  { code: "LSE", name: "London Stock Exchange", country: "United Kingdom", currency: "GBX" },
  { code: "SW", name: "SIX Swiss Exchange", country: "Switzerland", currency: "CHF" },
  { code: "MC", name: "Bolsa de Madrid", country: "Spain", currency: "EUR" },
  { code: "MI", name: "Borsa Italiana (Milan)", country: "Italy", currency: "EUR" },
  { code: "ST", name: "Nasdaq Stockholm", country: "Sweden", currency: "SEK" },
  { code: "CO", name: "Nasdaq Copenhagen", country: "Denmark", currency: "DKK" },
  { code: "HE", name: "Nasdaq Helsinki", country: "Finland", currency: "EUR" },
  { code: "OL", name: "Oslo Børs", country: "Norway", currency: "NOK" },
  { code: "VI", name: "Wiener Börse", country: "Austria", currency: "EUR" },
];

const BY_CODE = new Map(EUROPEAN_EXCHANGES.map((exchange) => [exchange.code, exchange]));

const US_TICKER = /^[A-Z][A-Z.]{0,5}$/;
const HOME_TICKER = /^([A-Z0-9][A-Z0-9-]{0,11})\.([A-Z]{1,5})$/;

/** The exchange of a European home listing, or undefined for anything else. */
export function europeanExchange(symbol: string): Exchange | undefined {
  const match = HOME_TICKER.exec(symbol);
  return match ? BY_CODE.get(match[2]!) : undefined;
}

export const isEuropeanListing = (symbol: string): boolean => europeanExchange(symbol) !== undefined;

/** Whether the desk can read this ticker at all: a US ticker or a European home listing. */
export function isKnownTicker(symbol: string): boolean {
  return isEuropeanListing(symbol) || US_TICKER.test(symbol);
}

/** What a ticker that matches neither form gets told. */
export const TICKER_HINT =
  "a US ticker such as NVDA, or a European listing written CODE.EXCHANGE such as KPN.AS (Amsterdam), " +
  "SAP.XETRA (Germany), MC.PA (Paris) or ULVR.LSE (London). Use find_listing to look one up by name";

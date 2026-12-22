import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** The width of an element, kept current as the chat column resizes. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export type Loaded<T> =
  | { state: "loading" }
  | { state: "ready"; data: T }
  | { state: "failed"; reason: string };

/** Answers kept for five minutes, so a reply that redraws does not ask the server again. */
const answers = new Map<string, { at: number; promise: Promise<unknown> }>();
const KEEP_MS = 5 * 60_000;

function read<T>(path: string): Promise<T> {
  const kept = answers.get(path);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.promise as Promise<T>;
  const promise = fetch(path).then(async (response) => {
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(text && text.length < 200 ? text : `The desk server answered ${response.status}.`);
    }
    return (await response.json()) as T;
  });
  answers.set(path, { at: Date.now(), promise });
  promise.catch(() => answers.delete(path));
  return promise;
}

/**
 * Reads `path` from the desk server once it has stopped changing for a moment:
 * while the agent is still writing a block, its text arrives in pieces.
 */
export function useDeskRead<T>(path: string | null): Loaded<T> {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  useEffect(() => {
    if (!path) return;
    let current = true;
    setLoaded({ state: "loading" });
    const timer = setTimeout(
      () => {
        read<T>(path).then(
          (data) => current && setLoaded({ state: "ready", data }),
          (error: unknown) =>
            current &&
            setLoaded({
              state: "failed",
              reason:
                error instanceof TypeError
                  ? "Cannot reach the desk server."
                  : error instanceof Error
                    ? error.message
                    : String(error),
            }),
        );
      },
      answers.has(path) ? 0 : 500,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path]);
  return loaded;
}

const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd0 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const money = (value: number): string => usd2.format(value);

const priceFormats = new Map<string, { money: (value: number) => string; moneyWhole: (value: number) => string }>();

/**
 * Price formatters for a listing's currency: $ for a US listing, € for Amsterdam,
 * "GBX" (pence) for most London shares, and so on.
 */
export function priceFormat(currency = "USD") {
  let formats = priceFormats.get(currency);
  if (!formats && currency === "GBX") {
    // London prices in pence, written the way the London market writes them: 1,234.5p.
    const two = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
    formats = { money: (value) => `${two.format(value)}p`, moneyWhole: (value) => `${whole.format(value)}p` };
    priceFormats.set(currency, formats);
  }
  if (!formats) {
    const two = new Intl.NumberFormat("en-US", { style: "currency", currency });
    const whole = new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 });
    formats = { money: (value) => two.format(value), moneyWhole: (value) => whole.format(value) };
    priceFormats.set(currency, formats);
  }
  return formats;
}
export const moneyWhole = (value: number): string => usd0.format(value);
export const shares = (value: number): string => compact.format(value);

/** "+1.25%" or "−0.40%": the sign is written, so colour is never the only cue. */
export const signedPct = (value: number | null, digits = 2): string =>
  value === null
    ? "n/a"
    : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}%`;
export const deltaClass = (value: number | null): string =>
  value === null || value === 0 ? "" : value > 0 ? "viz-up" : "viz-down";

const longDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const monthName = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
const asDate = (isoDay: string): Date => new Date(`${isoDay}T00:00:00Z`);
export const dayLong = (isoDay: string): string => longDay.format(asDate(isoDay));
export const dayShort = (isoDay: string): string => shortDay.format(asDate(isoDay));
export const monthOf = (isoDay: string): string => monthName.format(asDate(isoDay));

/** Round tick values that cover `min` to `max` in about `count` steps. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!(max > min)) return [min];
  const rough = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power;
  const ticks: number[] = [];
  for (let tick = Math.ceil(min / step) * step; tick <= max + step * 1e-9; tick += step) {
    ticks.push(Number(tick.toPrecision(12)));
  }
  return ticks;
}

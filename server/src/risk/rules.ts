import { RISK, type RiskConfig } from "./config.js";

/**
 * The risk manager. Plain code with no model in it: the same inputs always give
 * the same verdict, and nothing an agent writes can talk it out of a veto.
 *
 * A buy can come back approved, reduced (a cap lowered the size) or vetoed.
 * A sell only ever reduces risk, so it is checked for the kill switch, market
 * hours and that the shares exist. The desk is long only.
 */

export interface HeldPosition {
  symbol: string;
  qty: number;
  marketValue: number;
  /** Unknown sectors are not counted against the sector cap. */
  sector?: string | null;
}

export interface RiskInput {
  symbol: string;
  side: "buy" | "sell";
  /** The weight this stock should have after the trade, in percent of equity. 0 closes it. */
  targetPct: number;
  /** The price the size is worked out at. */
  price: number;
  account: { equity: number; lastEquity: number; cash: number };
  positions: readonly HeldPosition[];
  sector?: string | null;
  /** Average daily traded value in dollars; null when unknown. */
  avgDollarVolume?: number | null;
  /** Calendar days until the next earnings report; null when unknown. */
  daysToEarnings?: number | null;
  /** Correlation of daily returns with each holding, by symbol; left out when unknown. */
  correlations?: Readonly<Record<string, number>>;
  marketOpen: boolean;
  tradingHalted: boolean;
}

export interface RiskCheck {
  rule: string;
  /** fail vetoes the trade; reduce lowered its size; warn is shown to the person. */
  status: "pass" | "warn" | "reduce" | "fail";
  detail: string;
}

export interface RiskVerdict {
  outcome: "approved" | "reduced" | "vetoed";
  side: "buy" | "sell";
  symbol: string;
  /** Whole shares to trade. 0 when vetoed. */
  qty: number;
  /** qty times price. */
  notional: number;
  /** The stock's weight after the trade, in percent of equity. */
  resultingPct: number;
  checks: RiskCheck[];
}

const pct = (value: number): string => `${value.toFixed(2)}%`;
const usd = (value: number): string =>
  `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

export function assess(input: RiskInput, config: RiskConfig = RISK): RiskVerdict {
  const checks: RiskCheck[] = [];
  const check = (rule: string, status: RiskCheck["status"], detail: string): void => {
    checks.push({ rule, status, detail });
  };
  const { equity, lastEquity, cash } = input.account;
  const held = input.positions.find((position) => position.symbol === input.symbol);
  const heldValue = held?.marketValue ?? 0;
  const heldPct = equity > 0 ? (heldValue / equity) * 100 : 0;

  const verdict = (qty: number, reduced: boolean): RiskVerdict => {
    const vetoed = checks.some((item) => item.status === "fail") || qty <= 0;
    const traded = vetoed ? 0 : qty;
    const notional = traded * input.price;
    const after = input.side === "buy" ? heldValue + notional : heldValue - notional;
    return {
      outcome: vetoed ? "vetoed" : reduced ? "reduced" : "approved",
      side: input.side,
      symbol: input.symbol,
      qty: traded,
      notional: Number(notional.toFixed(2)),
      resultingPct: equity > 0 ? Number(((Math.max(after, 0) / equity) * 100).toFixed(2)) : 0,
      checks,
    };
  };

  // Rules for every order.
  check(
    "kill_switch",
    input.tradingHalted ? "fail" : "pass",
    input.tradingHalted ? "TRADING_HALTED is set: no orders go out." : "Trading is not halted.",
  );
  check(
    "market_hours",
    input.marketOpen ? "pass" : "fail",
    input.marketOpen ? "The market is open." : "The market is closed.",
  );
  const dataOk =
    equity > 0 && input.price > 0 && Number.isFinite(input.targetPct) && input.targetPct >= 0;
  check(
    "inputs",
    dataOk ? "pass" : "fail",
    dataOk ? "Equity, price and target are usable." : "Equity, price or target size is missing or invalid.",
  );
  if (!dataOk) return verdict(0, false);

  if (input.side === "sell") {
    if (!held || held.qty <= 0) {
      check("long_only", "fail", `No ${input.symbol} is held, and the desk does not short.`);
      return verdict(0, false);
    }
    if (input.targetPct >= heldPct) {
      check("sell_size", "fail", `Target ${pct(input.targetPct)} is not below the current ${pct(heldPct)}.`);
      return verdict(0, false);
    }
    const closing = input.targetPct === 0;
    const qty = closing
      ? held.qty
      : Math.min(held.qty, Math.floor((heldValue - (input.targetPct / 100) * equity) / input.price));
    check(
      "sell_size",
      qty > 0 ? "pass" : "fail",
      closing ? `Closing all ${held.qty} shares.` : `Selling ${qty} of ${held.qty} shares.`,
    );
    return verdict(qty, false);
  }

  // Rules that veto a buy outright.
  const dayChangePct = lastEquity > 0 ? ((equity - lastEquity) / lastEquity) * 100 : 0;
  const drawdownHit = dayChangePct <= -config.maxDailyDrawdownPct;
  check(
    "daily_drawdown",
    drawdownHit ? "fail" : "pass",
    `Account is ${pct(dayChangePct)} on the day; new buys stop at -${pct(config.maxDailyDrawdownPct)}.`,
  );

  check(
    "min_price",
    input.price >= config.minPrice ? "pass" : "fail",
    `Price $${input.price.toFixed(2)}; minimum $${config.minPrice.toFixed(2)}.`,
  );

  if (input.avgDollarVolume === null || input.avgDollarVolume === undefined) {
    check("liquidity", "fail", "Average traded value is unknown, so liquidity cannot be confirmed.");
  } else {
    check(
      "liquidity",
      input.avgDollarVolume >= config.minAvgDollarVolume ? "pass" : "fail",
      `Average daily traded value ${usd(input.avgDollarVolume)}; minimum ${usd(config.minAvgDollarVolume)}.`,
    );
  }

  if (input.daysToEarnings === null || input.daysToEarnings === undefined) {
    check(
      "earnings_blackout",
      config.requireEarningsDate ? "fail" : "warn",
      "The next earnings date is unknown.",
    );
  } else {
    const inBlackout =
      input.daysToEarnings >= 0 && input.daysToEarnings <= config.earningsBlackoutDays;
    check(
      "earnings_blackout",
      inBlackout ? "fail" : "pass",
      `Earnings in ${input.daysToEarnings} days; no buys within ${config.earningsBlackoutDays}.`,
    );
  }

  const openCount = input.positions.filter((position) => position.qty > 0).length;
  const newName = !held || held.qty <= 0;
  check(
    "max_open_positions",
    newName && openCount >= config.maxOpenPositions ? "fail" : "pass",
    `${openCount} positions open; limit ${config.maxOpenPositions}.`,
  );

  // Caps that lower the size.
  let allowedPct = input.targetPct;
  const cap = (rule: string, limitPct: number, passDetail: string, reduceDetail: string): void => {
    if (allowedPct > limitPct) {
      allowedPct = Math.max(limitPct, 0);
      check(rule, "reduce", reduceDetail);
    } else {
      check(rule, "pass", passDetail);
    }
  };

  cap(
    "max_position",
    config.maxPositionPct,
    `Target ${pct(input.targetPct)} is within the ${pct(config.maxPositionPct)} position limit.`,
    `Target ${pct(input.targetPct)} cut to the ${pct(config.maxPositionPct)} position limit.`,
  );

  if (!input.sector) {
    check("max_sector", "warn", "Sector unknown, so the sector limit was not applied.");
  } else {
    const othersPct =
      (input.positions
        .filter((position) => position.symbol !== input.symbol && position.sector === input.sector)
        .reduce((sum, position) => sum + position.marketValue, 0) /
        equity) *
      100;
    cap(
      "max_sector",
      config.maxSectorPct - othersPct,
      `${input.sector} would be ${pct(othersPct + allowedPct)} of equity; limit ${pct(config.maxSectorPct)}.`,
      `Other ${input.sector} holdings are ${pct(othersPct)} of equity; size cut to stay within ${pct(config.maxSectorPct)}.`,
    );
  }

  if (!input.correlations) {
    check("correlation", "warn", "Correlations unknown, so the correlation limit was not applied.");
  } else {
    const correlated = input.positions.filter(
      (position) =>
        position.symbol !== input.symbol &&
        (input.correlations?.[position.symbol] ?? 0) >= config.maxCorrelation,
    );
    const correlatedPct =
      (correlated.reduce((sum, position) => sum + position.marketValue, 0) / equity) * 100;
    const names = correlated.map((position) => position.symbol).join(", ") || "none";
    cap(
      "correlation",
      config.maxCorrelatedPct - correlatedPct,
      `Holdings correlated at ${config.maxCorrelation} or more: ${names}.`,
      `Correlated holdings (${names}) are ${pct(correlatedPct)} of equity; size cut to stay within ${pct(config.maxCorrelatedPct)} combined.`,
    );
  }

  cap(
    "cash",
    heldPct + (Math.max(cash, 0) / equity) * 100,
    `Cash ${usd(cash)} covers the purchase.`,
    `Cash ${usd(cash)} does not cover the full size; no margin is used.`,
  );

  const reduced = allowedPct < input.targetPct;
  const qty = Math.floor(((allowedPct / 100) * equity - heldValue) / input.price);
  if (qty < 1) {
    check(
      "size",
      "fail",
      allowedPct <= heldPct
        ? `${input.symbol} is already ${pct(heldPct)} of equity; the limits allow ${pct(allowedPct)}.`
        : "The allowed size is less than one share.",
    );
  }
  return verdict(qty, reduced);
}

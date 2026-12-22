import { randomUUID } from "node:crypto";
import type { Account, Asset, Clock, Order, OrderRequest, Position } from "../broker/alpaca.js";
import type { NextEarnings, Profile } from "../data/finnhub.js";
import type { Proposal, Store } from "../db/store.js";
import { ToolError } from "../errors.js";
import type { RiskConfig } from "../risk/config.js";
import { averageDollarVolume, returnCorrelation } from "../risk/correlation.js";
import { assess, type RiskCheck, type RiskInput, type RiskVerdict } from "../risk/rules.js";
import type { Bar } from "../technical/indicators.js";

/**
 * The two steps between a thesis and an order.
 *
 * propose: gathers the facts, runs the risk rules and stores the result. Nothing
 * leaves this process.
 * execute: runs only after the owner allowed it. It re-runs the rules on fresh
 * facts and sends the stored proposal, never numbers supplied by the model.
 */

/** A proposal nobody allowed within this time must be made again on current prices. */
export const PROPOSAL_TTL_MS = 15 * 60_000;
/** A limit price further than this from the last trade is refused as a likely mistake. */
const MAX_LIMIT_DISTANCE = 0.05;
/** Default limit: this far through the last trade, so the order is likely to fill. */
const LIMIT_CUSHION = 0.002;

export interface TradeDeps {
  store: Store;
  now: () => Date;
  halted: () => boolean;
  broker: {
    getAccount(signal?: AbortSignal): Promise<Account>;
    getPositions(signal?: AbortSignal): Promise<Position[]>;
    getClock(signal?: AbortSignal): Promise<Clock>;
    getLatestPrice(symbol: string, signal?: AbortSignal): Promise<number>;
    getAsset(symbol: string, signal?: AbortSignal): Promise<Asset>;
    getDailyBarsFor(symbols: readonly string[], calendarDays: number, signal?: AbortSignal): Promise<Record<string, Bar[]>>;
    submitOrder(order: OrderRequest, signal?: AbortSignal): Promise<Order>;
    getOrder(id: string, signal?: AbortSignal): Promise<Order>;
  };
  data: {
    getProfile(symbol: string, signal?: AbortSignal): Promise<Profile>;
    getNextEarnings(symbol: string, signal?: AbortSignal): Promise<NextEarnings>;
  };
  risk?: RiskConfig;
  /** How long to watch a new order for its fill. */
  fillWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ProposeInput {
  symbol: string;
  side: "buy" | "sell";
  targetPct: number;
  limitPrice?: number;
  stopPrice?: number;
  thesis: string;
  sessionId?: string;
}

const money = (value: number): string =>
  `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A lookup that failed leaves its rule as a warning instead of stopping the proposal. */
async function orNull<T>(lookup: Promise<T>, what: string): Promise<T | null> {
  try {
    return await lookup;
  } catch (error) {
    console.warn(`risk input unavailable (${what}):`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** Everything the risk rules read, gathered fresh. */
export async function gatherRiskInput(
  deps: TradeDeps,
  order: { symbol: string; side: "buy" | "sell"; targetPct: number; price?: number },
  signal?: AbortSignal,
): Promise<RiskInput> {
  const { broker, data } = deps;
  const [account, positions, clock, lastPrice, asset] = await Promise.all([
    broker.getAccount(signal),
    broker.getPositions(signal),
    broker.getClock(signal),
    broker.getLatestPrice(order.symbol, signal),
    broker.getAsset(order.symbol, signal),
  ]);
  if (!asset.tradable || asset.class !== "us_equity") {
    throw new ToolError(`${order.symbol} is not a tradable US stock at Alpaca.`);
  }

  const base = {
    symbol: order.symbol,
    side: order.side,
    targetPct: order.targetPct,
    price: order.price ?? lastPrice,
    account: { equity: account.equity, lastEquity: account.lastEquity, cash: account.cash },
    marketOpen: clock.is_open,
    tradingHalted: deps.halted(),
  };
  const long = positions.filter((position) => position.qty > 0);

  // A sale only needs to know what is held.
  if (order.side === "sell") {
    return {
      ...base,
      positions: long.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue })),
    };
  }

  const others = long.map((position) => position.symbol).filter((s) => s !== order.symbol);
  const [bars, profile, earnings, otherProfiles] = await Promise.all([
    orNull(broker.getDailyBarsFor([order.symbol, ...others], 150, signal), "daily bars"),
    orNull(data.getProfile(order.symbol, signal), "industry"),
    orNull(data.getNextEarnings(order.symbol, signal), "earnings date"),
    Promise.all(others.map((s) => orNull(data.getProfile(s, signal), `industry of ${s}`))),
  ]);
  const industryOf = new Map(others.map((s, i) => [s, otherProfiles[i]?.industry ?? null]));
  industryOf.set(order.symbol, profile?.industry ?? null);

  const own = bars?.[order.symbol] ?? [];
  let correlations: Record<string, number> | undefined;
  if (bars) {
    correlations = {};
    for (const other of others) {
      const value = returnCorrelation(own, bars[other] ?? []);
      if (value !== null) correlations[other] = Number(value.toFixed(3));
    }
  }

  return {
    ...base,
    positions: long.map((p) => ({
      symbol: p.symbol,
      qty: p.qty,
      marketValue: p.marketValue,
      sector: industryOf.get(p.symbol) ?? null,
    })),
    sector: profile?.industry ?? null,
    avgDollarVolume: averageDollarVolume(own),
    daysToEarnings: earnings?.daysTo ?? null,
    correlations,
  };
}

const roundCent = (value: number, up: boolean): number =>
  (up ? Math.ceil(value * 100 - 1e-9) : Math.floor(value * 100 + 1e-9)) / 100;

function describe(proposal: {
  side: string;
  symbol: string;
  qty: number;
  limitPrice: number;
  verdict: RiskVerdict;
  targetPct: number;
}): string {
  const { verdict } = proposal;
  if (verdict.outcome === "vetoed") {
    const reasons = verdict.checks.filter((check) => check.status === "fail").map((check) => check.detail);
    return `VETOED: ${proposal.side} ${proposal.symbol}. ${reasons.join(" ")}`;
  }
  const head =
    `${proposal.side.toUpperCase()} ${verdict.qty} ${proposal.symbol}, limit ${money(proposal.limitPrice)}, ` +
    `about ${money(verdict.notional)}. Position after: ${verdict.resultingPct}% of equity.`;
  const cuts = verdict.checks.filter((check) => check.status === "reduce").map((check) => check.detail);
  return cuts.length ? `${head} Reduced from ${proposal.targetPct}%: ${cuts.join(" ")}` : head;
}

export interface ProposeResult {
  proposal_id: string;
  outcome: RiskVerdict["outcome"];
  summary: string;
  qty: number;
  limit_price: number;
  position_after_pct: number;
  stop_price_noted: number | null;
  /** Every rule that did not simply pass. */
  rules: RiskCheck[];
  next: string;
}

export async function propose(
  deps: TradeDeps,
  input: ProposeInput,
  signal?: AbortSignal,
): Promise<ProposeResult> {
  if (!Number.isFinite(input.targetPct) || input.targetPct < 0 || input.targetPct > 100) {
    throw new ToolError("target_pct must be between 0 and 100: the weight the stock should have after the trade.");
  }
  const lastPrice = await deps.broker.getLatestPrice(input.symbol, signal);
  const buying = input.side === "buy";
  const limitPrice =
    input.limitPrice ?? roundCent(lastPrice * (buying ? 1 + LIMIT_CUSHION : 1 - LIMIT_CUSHION), buying);
  if (!(limitPrice > 0) || Math.abs(limitPrice - lastPrice) / lastPrice > MAX_LIMIT_DISTANCE) {
    throw new ToolError(
      `Limit ${money(limitPrice)} is more than ${MAX_LIMIT_DISTANCE * 100}% from the last trade at ${money(lastPrice)}. Use a limit near the market.`,
    );
  }
  if (input.stopPrice !== undefined && buying && !(input.stopPrice > 0 && input.stopPrice < limitPrice)) {
    throw new ToolError(`A stop for a buy must be below the limit price ${money(limitPrice)}.`);
  }

  // A buy is sized at its limit, the most it can cost.
  const riskInput = await gatherRiskInput(
    deps,
    { symbol: input.symbol, side: input.side, targetPct: input.targetPct, price: limitPrice },
    signal,
  );
  const verdict = assess(riskInput, deps.risk);
  const draft = {
    id: randomUUID(),
    sessionId: input.sessionId ?? null,
    symbol: input.symbol,
    side: input.side,
    targetPct: input.targetPct,
    qty: verdict.qty,
    limitPrice,
    stopPrice: input.stopPrice ?? null,
    thesis: input.thesis,
    verdict,
  };
  const summary = describe(draft);
  const proposal = deps.store.createProposal({
    ...draft,
    summary,
    status: verdict.outcome === "vetoed" ? "vetoed" : "pending",
  });

  return {
    proposal_id: proposal.id,
    outcome: verdict.outcome,
    summary,
    qty: verdict.qty,
    limit_price: limitPrice,
    position_after_pct: verdict.resultingPct,
    stop_price_noted: proposal.stopPrice,
    rules: verdict.checks.filter((check) => check.status !== "pass"),
    next:
      verdict.outcome === "vetoed"
        ? "The risk rules vetoed this trade. Tell the owner which rule and why. Do not call execute_trade, and do not propose a variation that works around the rule."
        : `Call execute_trade with this proposal_id and this summary, copied exactly. The owner is asked to allow it. The proposal expires in ${PROPOSAL_TTL_MS / 60_000} minutes.`,
  };
}

/** The latest proposals, with those nobody allowed in time shown as expired. */
export function listProposals(deps: Pick<TradeDeps, "store" | "now">, limit = 50): Proposal[] {
  deps.store.expirePending(new Date(deps.now().getTime() - PROPOSAL_TTL_MS));
  return deps.store.listProposals(limit);
}

export interface ExecuteResult {
  proposal_id: string;
  status: Proposal["status"] | "not_found";
  message: string;
  order_id?: string;
  qty?: number;
  filled_qty?: number;
  fill_price?: number | null;
}

const DONE = new Set(["filled", "canceled", "expired", "rejected", "done_for_day"]);

/** Sends an allowed proposal to the broker. Call it only once the owner said yes. */
export async function execute(
  deps: TradeDeps,
  proposalId: string,
  signal?: AbortSignal,
): Promise<ExecuteResult> {
  const { store } = deps;
  const proposal = store.getProposal(proposalId);
  if (!proposal) {
    return { proposal_id: proposalId, status: "not_found", message: "No proposal has this id." };
  }
  const reply = (current: Proposal, message: string, extra: Partial<ExecuteResult> = {}): ExecuteResult => ({
    proposal_id: current.id,
    status: current.status,
    message,
    ...extra,
  });

  if (proposal.status !== "pending") {
    return reply(proposal, `This proposal is ${proposal.status} and cannot be executed. No order was sent now.`);
  }
  if (deps.now().getTime() - Date.parse(proposal.createdAt) > PROPOSAL_TTL_MS) {
    const expired = store.update(proposal.id, { status: "expired", note: "Not allowed in time." });
    return reply(expired, "The proposal expired before it was allowed. Propose the trade again so it is sized on current prices. No order was sent.");
  }
  if (!store.claim(proposal.id)) {
    return reply(store.getProposal(proposal.id)!, "This proposal is already being executed. No second order was sent.");
  }

  try {
    // The facts may have changed since the proposal: check again.
    const fresh = assess(
      await gatherRiskInput(
        deps,
        { symbol: proposal.symbol, side: proposal.side, targetPct: proposal.targetPct, price: proposal.limitPrice },
        signal,
      ),
      deps.risk,
    );
    if (fresh.outcome === "vetoed") {
      const reasons = fresh.checks.filter((check) => check.status === "fail").map((check) => check.detail).join(" ");
      const vetoed = store.update(proposal.id, { status: "vetoed", note: `Vetoed at execution: ${reasons}` });
      return reply(vetoed, `The risk rules vetoed the order when it was re-checked: ${reasons} No order was sent.`);
    }
    // Never more than the owner was shown.
    const qty = Math.min(proposal.qty, fresh.qty);

    let order = await deps.broker.submitOrder(
      { symbol: proposal.symbol, side: proposal.side, qty, limitPrice: proposal.limitPrice, clientOrderId: proposal.id },
      signal,
    );
    store.update(proposal.id, { status: "submitted", qty, orderId: order.id });

    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const deadline = deps.now().getTime() + (deps.fillWaitMs ?? 20_000);
    while (!DONE.has(order.status) && deps.now().getTime() < deadline) {
      await sleep(1000);
      order = await deps.broker.getOrder(order.id, signal);
    }

    const filledQty = Number(order.filled_qty);
    const fillPrice = order.filled_avg_price === null ? null : Number(order.filled_avg_price);
    const status: Proposal["status"] =
      order.status === "filled"
        ? "filled"
        : filledQty > 0
          ? "partially_filled"
          : order.status === "rejected" || order.status === "canceled" || order.status === "expired"
            ? "failed"
            : "submitted";
    const done = store.update(proposal.id, {
      status,
      filledQty,
      fillPrice,
      note: status === "failed" ? `Broker status: ${order.status}` : null,
    });
    const message =
      status === "filled"
        ? `Filled: ${proposal.side} ${filledQty} ${proposal.symbol} at ${money(fillPrice ?? proposal.limitPrice)} on the paper account.`
        : status === "partially_filled"
          ? `Partly filled: ${filledQty} of ${qty} ${proposal.symbol} at ${money(fillPrice ?? proposal.limitPrice)}. The rest is a working day order.`
          : status === "failed"
            ? `The broker ended the order as ${order.status}. Nothing was filled.`
            : `The order is at the broker but not filled yet. It is a day order with limit ${money(proposal.limitPrice)} and stays open until the close.`;
    return reply(done, message, { order_id: order.id, qty, filled_qty: filledQty, fill_price: fillPrice });
  } catch (error) {
    const reason = error instanceof ToolError ? error.message : "The order could not be sent.";
    if (!(error instanceof ToolError)) console.error("execute failed", error);
    const current = store.getProposal(proposal.id)!;
    // An order that reached the broker stays as it is; one that never did is failed.
    if (current.orderId) {
      return reply(current, `The order was sent, but its status could not be read: ${reason} Check the paper account before trying anything else.`, { order_id: current.orderId });
    }
    const failed = store.update(proposal.id, { status: "failed", note: reason });
    return reply(failed, `No order was placed. ${reason}`);
  }
}

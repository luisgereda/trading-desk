/**
 * Orders the owner places with the Buy and Sell buttons under a verdict.
 *
 * Two steps, both on the desk server:
 * 1. `checkOrder` runs the risk rules on the size the owner set and stores the
 *    proposal. Nothing goes to the broker.
 * 2. `placeOrder` sends that stored proposal, by id, to the Alpaca paper account.
 *    The server re-checks the rules on fresh data first.
 */

export type Side = "buy" | "sell";

export interface OrderRequest {
  symbol: string;
  side: Side;
  /** The weight the stock should have after the trade, in percent of equity. */
  targetPct: number;
  stopPrice?: number;
  thesis: string;
}

export interface RuleResult {
  rule: string;
  status: "pass" | "warn" | "reduce" | "fail";
  detail: string;
}

/** What the risk rules returned, as the server's propose route answers it. */
export interface CheckedOrder {
  proposal_id: string;
  outcome: "approved" | "reduced" | "vetoed";
  summary: string;
  qty: number;
  limit_price: number;
  position_after_pct: number;
  stop_price_noted: number | null;
  rules: RuleResult[];
}

/** What the broker step returned. */
export interface PlacedOrder {
  proposal_id: string;
  status: string;
  message: string;
  qty?: number;
  filled_qty?: number;
  fill_price?: number | null;
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: {
        "x-desk-request": "1",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Cannot reach the desk server.");
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      text && text.length < 300
        ? text
        : `The desk server answered ${response.status}.`,
    );
  }
  return (await response.json()) as T;
}

export const checkOrder = (order: OrderRequest): Promise<CheckedOrder> =>
  post<CheckedOrder>("/api/proposals", {
    symbol: order.symbol,
    side: order.side,
    target_pct: order.targetPct,
    stop_price: order.stopPrice,
    thesis: order.thesis,
  });

export const placeOrder = (proposalId: string): Promise<PlacedOrder> =>
  post<PlacedOrder>(`/api/proposals/${encodeURIComponent(proposalId)}/execute`);

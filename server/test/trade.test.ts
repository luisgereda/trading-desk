import { describe, expect, it } from "vitest";
import type { Order, OrderRequest, Position } from "../src/broker/alpaca.js";
import { Store } from "../src/db/store.js";
import { ToolError } from "../src/errors.js";
import { averageDollarVolume, pearson, returnCorrelation } from "../src/risk/correlation.js";
import type { Bar } from "../src/technical/indicators.js";
import { execute, listProposals, propose, PROPOSAL_TTL_MS, type TradeDeps } from "../src/trade/service.js";

const START = Date.parse("2026-12-15T15:00:00Z");

const dayBar = (index: number, close: number, volume = 1_000_000): Bar => ({
  t: new Date(Date.parse("2026-06-01T04:00:00Z") + index * 86_400_000).toISOString(),
  o: close,
  h: close + 1,
  l: close - 1,
  c: close,
  v: volume,
});

/** 100 flat bars at $100 and a million shares: $100M traded a day. */
const flatBars = (): Bar[] => Array.from({ length: 100 }, (_, i) => dayBar(i, 100));
/** 100 bars that zigzag, the same way for every stock given the same seed. */
const wavyBars = (seed = 1): Bar[] =>
  Array.from({ length: 100 }, (_, i) => dayBar(i, 100 + Math.sin(i * seed) * 5));

const position = (symbol: string, qty: number, price = 100): Position => ({
  symbol,
  qty,
  side: "long",
  avgEntryPrice: price,
  currentPrice: price,
  marketValue: qty * price,
  unrealizedPl: 0,
  unrealizedPlPct: 0,
});

/** A fake desk: a $100,000 paper account, an open market, and a broker that fills at the limit. */
function desk() {
  const world = {
    time: START,
    equity: 100_000,
    lastEquity: 100_000,
    cash: 100_000,
    positions: [] as Position[],
    marketOpen: true,
    price: 100,
    halted: false,
    tradable: true,
    /** What the broker reports once the order is looked up. */
    orderStatus: "filled",
    filledQty: undefined as number | undefined,
    brokerDown: false,
    finnhubDown: false,
    bars: {} as Record<string, Bar[]>,
    orders: [] as OrderRequest[],
  };
  const now = () => new Date(world.time);
  const orderOf = (request: OrderRequest, status: string): Order => {
    const filled = status === "filled" ? request.qty : (world.filledQty ?? 0);
    return {
      id: `order-${request.clientOrderId}`,
      client_order_id: request.clientOrderId,
      symbol: request.symbol,
      side: request.side,
      status,
      qty: String(request.qty),
      filled_qty: String(filled),
      filled_avg_price: filled > 0 ? request.limitPrice.toFixed(2) : null,
      limit_price: request.limitPrice.toFixed(2),
      submitted_at: now().toISOString(),
    };
  };
  const deps: TradeDeps = {
    store: new Store(":memory:", now),
    now,
    halted: () => world.halted,
    broker: {
      getAccount: async () => ({
        status: "ACTIVE",
        equity: world.equity,
        lastEquity: world.lastEquity,
        cash: world.cash,
        buyingPower: world.cash,
      }),
      getPositions: async () => world.positions,
      getClock: async () => ({ is_open: world.marketOpen, timestamp: now().toISOString(), next_open: "", next_close: "" }),
      getLatestPrice: async () => world.price,
      getAsset: async (symbol) => ({ symbol, name: symbol, class: "us_equity", status: "active", tradable: world.tradable }),
      getDailyBarsFor: async (symbols) =>
        Object.fromEntries(symbols.map((symbol) => [symbol, world.bars[symbol] ?? flatBars()])),
      submitOrder: async (request) => {
        if (world.brokerDown) throw new ToolError("Alpaca answered 422 for /v2/orders. insufficient buying power");
        world.orders.push(request);
        return orderOf(request, "new");
      },
      getOrder: async () => orderOf(world.orders.at(-1)!, world.orderStatus),
    },
    data: {
      getProfile: async () => {
        if (world.finnhubDown) throw new ToolError("Finnhub answered 500.");
        return { name: "Company", industry: "Technology", marketCapMillions: 1000, country: "US", currency: "USD" };
      },
      getNextEarnings: async () => {
        if (world.finnhubDown) throw new ToolError("Finnhub answered 500.");
        return { date: "2027-02-01", daysTo: 48 };
      },
    },
    fillWaitMs: 5000,
    sleep: async (ms) => {
      world.time += ms;
    },
  };
  const buy = (targetPct = 4, extra: Partial<Parameters<typeof propose>[1]> = {}) =>
    propose(deps, { symbol: "NEW", side: "buy", targetPct, thesis: "A thesis for the record.", ...extra });
  return { world, deps, buy };
}

describe("propose", () => {
  it("sizes a buy at its limit price, stores it as pending and sends nothing", async () => {
    const { world, deps, buy } = desk();
    const result = await buy();
    // limit = 100 * 1.002 = 100.20; 4% of 100,000 = 4,000; 4,000 / 100.20 = 39.9 -> 39 shares
    expect(result.outcome).toBe("approved");
    expect(result.limit_price).toBe(100.2);
    expect(result.qty).toBe(39);
    expect(result.summary).toBe("BUY 39 NEW, limit $100.20, about $3,907.80. Position after: 3.91% of equity.");
    expect(result.rules).toEqual([]);
    expect(result.next).toMatch(/execute_trade/);
    expect(deps.store.getProposal(result.proposal_id)?.status).toBe("pending");
    expect(world.orders).toHaveLength(0);
  });

  it("reduces an oversized buy to the position limit and says why", async () => {
    const { buy } = desk();
    const result = await buy(40);
    expect(result.outcome).toBe("reduced");
    expect(result.qty).toBe(49); // 5,000 / 100.20
    expect(result.rules.map((rule) => rule.rule)).toEqual(["max_position"]);
    expect(result.summary).toMatch(/Reduced from 40%/);
  });

  it("stores a veto and tells the model not to execute it", async () => {
    const { world, deps, buy } = desk();
    world.marketOpen = false;
    const result = await buy();
    expect(result.outcome).toBe("vetoed");
    expect(result.qty).toBe(0);
    expect(result.summary).toMatch(/^VETOED: buy NEW\. The market is closed\./);
    expect(result.next).toMatch(/Do not call execute_trade/);
    expect(deps.store.getProposal(result.proposal_id)?.status).toBe("vetoed");
  });

  it("refuses a limit far from the market, a stop above the limit and an untradable stock", async () => {
    const { world, buy } = desk();
    await expect(buy(4, { limitPrice: 111 })).rejects.toThrow(/more than 5% from the last trade/);
    await expect(buy(4, { stopPrice: 101 })).rejects.toThrow(/stop for a buy must be below/);
    await expect(buy(140)).rejects.toThrow(/between 0 and 100/);
    world.tradable = false;
    await expect(buy()).rejects.toThrow(/not a tradable US stock/);
  });

  it("turns a Finnhub outage into warnings instead of failing or silently passing", async () => {
    const { world, buy } = desk();
    world.finnhubDown = true;
    const result = await buy();
    expect(result.outcome).toBe("approved");
    expect(result.rules.map((rule) => [rule.rule, rule.status])).toEqual([
      ["earnings_blackout", "warn"],
      ["max_sector", "warn"],
    ]);
  });

  it("measures correlation with holdings from their daily returns", async () => {
    const { world, buy } = desk();
    world.positions = [position("AAA", 80), position("BBB", 80)]; // 8% each
    world.bars = { NEW: wavyBars(1), AAA: wavyBars(1), BBB: wavyBars(2.3) };
    const result = await buy();
    // AAA moves exactly like NEW: 8% correlated already, so 2% of room -> 2,000 / 100.20 = 19
    expect(result.outcome).toBe("reduced");
    expect(result.qty).toBe(19);
    expect(result.rules.find((rule) => rule.rule === "correlation")?.detail).toMatch(/AAA/);
    expect(result.rules.find((rule) => rule.rule === "correlation")?.detail).not.toMatch(/BBB/);
  });

  it("closes a held position with a sell at target 0", async () => {
    const { world, deps } = desk();
    world.positions = [position("HELD", 30)];
    const result = await propose(deps, { symbol: "HELD", side: "sell", targetPct: 0, thesis: "Thesis broken: closing." });
    expect(result.outcome).toBe("approved");
    expect(result.qty).toBe(30);
    expect(result.limit_price).toBe(99.8); // 100 * 0.998, just under the market
  });
});

describe("execute", () => {
  it("sends the stored proposal once, with its id as the broker's idempotency key", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("filled");
    expect(result.filled_qty).toBe(39);
    expect(result.fill_price).toBe(100.2);
    expect(world.orders).toEqual([
      { symbol: "NEW", side: "buy", qty: 39, limitPrice: 100.2, clientOrderId: proposal.proposal_id },
    ]);
    const kinds = deps.store.auditTrail(proposal.proposal_id).map((entry) => entry.kind);
    expect(kinds).toEqual(["proposal_created", "proposal_updated", "proposal_updated"]);
  });

  it("does not send a second order for the same proposal", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    await execute(deps, proposal.proposal_id);
    const again = await execute(deps, proposal.proposal_id);
    expect(again.status).toBe("filled");
    expect(again.message).toMatch(/cannot be executed/);
    expect(world.orders).toHaveLength(1);
  });

  it("sends one order when two requests arrive together", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    const results = await Promise.all([
      execute(deps, proposal.proposal_id),
      execute(deps, proposal.proposal_id),
    ]);
    expect(world.orders).toHaveLength(1);
    expect(results.filter((result) => /already being executed|cannot be executed/.test(result.message))).toHaveLength(1);
  });

  it("refuses a vetoed proposal and an unknown id", async () => {
    const { world, deps, buy } = desk();
    world.marketOpen = false;
    const vetoed = await buy();
    world.marketOpen = true;
    expect((await execute(deps, vetoed.proposal_id)).status).toBe("vetoed");
    expect((await execute(deps, "no-such-id")).status).toBe("not_found");
    expect(world.orders).toHaveLength(0);
  });

  it("expires a proposal nobody allowed in time", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    world.time += PROPOSAL_TTL_MS + 1000;
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("expired");
    expect(world.orders).toHaveLength(0);
  });

  it("lists a proposal nobody allowed in time as expired, and leaves a fresh one pending", async () => {
    const { world, deps, buy } = desk();
    const old = await buy();
    world.time += PROPOSAL_TTL_MS + 1000;
    const fresh = await buy();
    const listed = listProposals(deps);
    expect(listed.find((p) => p.id === old.proposal_id)?.status).toBe("expired");
    expect(listed.find((p) => p.id === fresh.proposal_id)?.status).toBe("pending");
  });

  it("re-checks the rules: a market that closed since the proposal vetoes the order", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    world.marketOpen = false;
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("vetoed");
    expect(result.message).toMatch(/market is closed/);
    expect(world.orders).toHaveLength(0);
  });

  it("re-checks the rules: the kill switch set since the proposal vetoes the order", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    world.halted = true;
    expect((await execute(deps, proposal.proposal_id)).status).toBe("vetoed");
    expect(world.orders).toHaveLength(0);
  });

  it("sends fewer shares when the limits tightened, never more than the owner was shown", async () => {
    const tighter = desk();
    const first = await tighter.buy();
    tighter.world.cash = 2000; // room for 19 shares at 100.20
    await execute(tighter.deps, first.proposal_id);
    expect(tighter.world.orders[0]?.qty).toBe(19);

    const looser = desk();
    const second = await looser.buy();
    looser.world.equity = 200_000; // 4% would now be 79 shares
    await execute(looser.deps, second.proposal_id);
    expect(looser.world.orders[0]?.qty).toBe(39);
  });

  it("reports a broker refusal as failed, with the broker's reason and no order", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    world.brokerDown = true;
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/No order was placed.*insufficient buying power/);
    expect(deps.store.getProposal(proposal.proposal_id)?.status).toBe("failed");
  });

  it("says so when the order is working but not filled yet", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    world.orderStatus = "new";
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("submitted");
    expect(result.filled_qty).toBe(0);
    expect(result.message).toMatch(/not filled yet/);
  });

  it("reports a partial fill", async () => {
    const { world, deps, buy } = desk();
    const proposal = await buy();
    world.orderStatus = "partially_filled";
    world.filledQty = 10;
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("partially_filled");
    expect(result.filled_qty).toBe(10);
  });

  it("sells exactly the held shares", async () => {
    const { world, deps } = desk();
    world.positions = [position("HELD", 30)];
    const proposal = await propose(deps, { symbol: "HELD", side: "sell", targetPct: 0, thesis: "Thesis broken: closing." });
    const result = await execute(deps, proposal.proposal_id);
    expect(result.status).toBe("filled");
    expect(world.orders[0]).toMatchObject({ symbol: "HELD", side: "sell", qty: 30, limitPrice: 99.8 });
  });
});

describe("store", () => {
  it("lets exactly one caller claim a pending proposal", async () => {
    const { deps, buy } = desk();
    const proposal = await buy();
    expect(deps.store.claim(proposal.proposal_id)).toBe(true);
    expect(deps.store.claim(proposal.proposal_id)).toBe(false);
    expect(deps.store.getProposal(proposal.proposal_id)?.status).toBe("submitting");
  });

  it("keeps each headline once per symbol", () => {
    const store = new Store(":memory:");
    const item = { id: 7, symbol: "NVDA", headline: "H", summary: "S", source: "benzinga", url: "https://example.com", publishedAt: "2026-12-15T12:00:00Z" };
    expect(store.saveNews([item, { ...item, id: 8 }])).toBe(2);
    expect(store.saveNews([item, { ...item, id: 9 }])).toBe(1);
    expect(store.saveNews([{ ...item, symbol: "AMD" }])).toBe(1);
    expect(store.listNews("NVDA")).toHaveLength(3);
  });
});

describe("correlation helpers", () => {
  it("pearson: identical is 1, mirrored is -1, flat is undefined", () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 10);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 10);
    expect(pearson([1, 2, 3, 4], [5, 5, 5, 5])).toBeNull();
    expect(pearson([1], [1])).toBeNull();
  });

  it("returnCorrelation compares returns on shared days and needs 30 of them", () => {
    expect(returnCorrelation(wavyBars(1), wavyBars(1))).toBeCloseTo(1, 10);
    expect(Math.abs(returnCorrelation(wavyBars(1), wavyBars(2.3))!)).toBeLessThan(0.8);
    expect(returnCorrelation(wavyBars(1).slice(0, 20), wavyBars(1))).toBeNull();
  });

  it("averageDollarVolume is the mean of close times volume", () => {
    expect(averageDollarVolume(flatBars())).toBe(100_000_000);
    expect(averageDollarVolume(flatBars().slice(0, 10))).toBeNull();
  });
});

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RiskVerdict } from "../risk/rules.js";

/**
 * pending: passed the risk rules, waiting for the owner.
 * submitting: the owner allowed it and the order is on its way (held by one caller).
 * submitted: at the broker, not filled yet. filled / partially_filled: done.
 * vetoed: the risk rules refused it. expired: nobody allowed it in time.
 * failed: the broker refused it.
 */
export type ProposalStatus =
  | "pending"
  | "submitting"
  | "submitted"
  | "filled"
  | "partially_filled"
  | "vetoed"
  | "expired"
  | "failed";

export interface Proposal {
  id: string;
  createdAt: string;
  updatedAt: string;
  sessionId: string | null;
  symbol: string;
  side: "buy" | "sell";
  targetPct: number;
  qty: number;
  limitPrice: number;
  stopPrice: number | null;
  thesis: string;
  summary: string;
  status: ProposalStatus;
  verdict: RiskVerdict;
  orderId: string | null;
  filledQty: number | null;
  fillPrice: number | null;
  note: string | null;
}

export type NewProposal = Omit<
  Proposal,
  "createdAt" | "updatedAt" | "orderId" | "filledQty" | "fillPrice" | "note"
>;

export interface StoredNews {
  id: number;
  symbol: string;
  headline: string;
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
}

type Row = Record<string, string | number | null>;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    session_id TEXT,
    symbol TEXT NOT NULL,
    side TEXT NOT NULL,
    target_pct REAL NOT NULL,
    qty REAL NOT NULL,
    limit_price REAL NOT NULL,
    stop_price REAL,
    thesis TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL,
    verdict TEXT NOT NULL,
    order_id TEXT,
    filled_qty REAL,
    fill_price REAL,
    note TEXT
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT,
    data TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS news_items (
    id INTEGER NOT NULL,
    symbol TEXT NOT NULL,
    headline TEXT NOT NULL,
    summary TEXT NOT NULL,
    source TEXT NOT NULL,
    url TEXT NOT NULL,
    published_at TEXT NOT NULL,
    PRIMARY KEY (id, symbol)
  );
  CREATE TABLE IF NOT EXISTS data_cache (
    key TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS data_usage (
    provider TEXT NOT NULL,
    day TEXT NOT NULL,
    calls INTEGER NOT NULL,
    PRIMARY KEY (provider, day)
  );
`;

const toProposal = (row: Row): Proposal => ({
  id: String(row.id),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  sessionId: row.session_id === null ? null : String(row.session_id),
  symbol: String(row.symbol),
  side: row.side === "sell" ? "sell" : "buy",
  targetPct: Number(row.target_pct),
  qty: Number(row.qty),
  limitPrice: Number(row.limit_price),
  stopPrice: row.stop_price === null ? null : Number(row.stop_price),
  thesis: String(row.thesis),
  summary: String(row.summary),
  status: String(row.status) as ProposalStatus,
  verdict: JSON.parse(String(row.verdict)) as RiskVerdict,
  orderId: row.order_id === null ? null : String(row.order_id),
  filledQty: row.filled_qty === null ? null : Number(row.filled_qty),
  fillPrice: row.fill_price === null ? null : Number(row.fill_price),
  note: row.note === null ? null : String(row.note),
});

/** Proposals, the audit trail and the news the desk has read, in one SQLite file. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(
    path = ":memory:",
    private readonly now: () => Date = () => new Date(),
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  createProposal(proposal: NewProposal): Proposal {
    const at = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO proposals (id, created_at, updated_at, session_id, symbol, side, target_pct,
           qty, limit_price, stop_price, thesis, summary, status, verdict)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        proposal.id,
        at,
        at,
        proposal.sessionId,
        proposal.symbol,
        proposal.side,
        proposal.targetPct,
        proposal.qty,
        proposal.limitPrice,
        proposal.stopPrice,
        proposal.thesis,
        proposal.summary,
        proposal.status,
        JSON.stringify(proposal.verdict),
      );
    this.audit("proposal_created", proposal.id, {
      symbol: proposal.symbol,
      side: proposal.side,
      qty: proposal.qty,
      status: proposal.status,
    });
    return this.getProposal(proposal.id)!;
  }

  getProposal(id: string): Proposal | undefined {
    const row = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Row | undefined;
    return row ? toProposal(row) : undefined;
  }

  listProposals(limit = 50): Proposal[] {
    const rows = this.db
      .prepare("SELECT * FROM proposals ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(limit) as Row[];
    return rows.map(toProposal);
  }

  /** Marks pending proposals created before `cutoff` as expired. Returns how many. */
  expirePending(cutoff: Date): number {
    const at = this.now().toISOString();
    const result = this.db
      .prepare(
        `UPDATE proposals SET status = 'expired', note = 'Not allowed in time.', updated_at = ?
         WHERE status = 'pending' AND created_at < ?`,
      )
      .run(at, cutoff.toISOString());
    return Number(result.changes);
  }

  /**
   * Moves a pending proposal to submitting, for exactly one caller. A second
   * click or a retry gets false, so one proposal can never become two orders.
   */
  claim(id: string): boolean {
    const result = this.db
      .prepare("UPDATE proposals SET status = 'submitting', updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(this.now().toISOString(), id);
    return Number(result.changes) === 1;
  }

  update(
    id: string,
    patch: Partial<Pick<Proposal, "status" | "qty" | "orderId" | "filledQty" | "fillPrice" | "note">>,
  ): Proposal {
    const columns: Record<string, string> = {
      status: "status",
      qty: "qty",
      orderId: "order_id",
      filledQty: "filled_qty",
      fillPrice: "fill_price",
      note: "note",
    };
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    const sets = entries.map(([key]) => `${columns[key]} = ?`).concat("updated_at = ?");
    this.db
      .prepare(`UPDATE proposals SET ${sets.join(", ")} WHERE id = ?`)
      .run(...entries.map(([, value]) => value as string | number | null), this.now().toISOString(), id);
    this.audit("proposal_updated", id, patch);
    return this.getProposal(id)!;
  }

  audit(kind: string, ref: string | null, data: unknown): void {
    this.db
      .prepare("INSERT INTO audit_log (at, kind, ref, data) VALUES (?, ?, ?, ?)")
      .run(this.now().toISOString(), kind, ref, JSON.stringify(data));
  }

  auditTrail(ref: string): { at: string; kind: string; data: unknown }[] {
    const rows = this.db
      .prepare("SELECT at, kind, data FROM audit_log WHERE ref = ? ORDER BY id")
      .all(ref) as Row[];
    return rows.map((row) => ({
      at: String(row.at),
      kind: String(row.kind),
      data: JSON.parse(String(row.data)) as unknown,
    }));
  }

  /** Saves each headline once per symbol. Returns how many were new. */
  saveNews(items: readonly StoredNews[]): number {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO news_items (id, symbol, headline, summary, source, url, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    let added = 0;
    for (const item of items) {
      added += Number(
        insert.run(item.id, item.symbol, item.headline, item.summary, item.source, item.url, item.publishedAt)
          .changes,
      );
    }
    return added;
  }

  listNews(symbol: string, limit = 50): StoredNews[] {
    const rows = this.db
      .prepare("SELECT * FROM news_items WHERE symbol = ? ORDER BY published_at DESC LIMIT ?")
      .all(symbol, limit) as Row[];
    return rows.map((row) => ({
      id: Number(row.id),
      symbol: String(row.symbol),
      headline: String(row.headline),
      summary: String(row.summary),
      source: String(row.source),
      url: String(row.url),
      publishedAt: String(row.published_at),
    }));
  }

  /** A data provider's answer saved earlier, with when it was fetched. */
  cached(key: string): { fetchedAt: Date; body: unknown } | undefined {
    const row = this.db.prepare("SELECT fetched_at, body FROM data_cache WHERE key = ?").get(key) as
      | Row
      | undefined;
    return row ? { fetchedAt: new Date(String(row.fetched_at)), body: JSON.parse(String(row.body)) } : undefined;
  }

  saveCached(key: string, body: unknown): void {
    this.db
      .prepare("INSERT OR REPLACE INTO data_cache (key, fetched_at, body) VALUES (?, ?, ?)")
      .run(key, this.now().toISOString(), JSON.stringify(body));
  }

  /** Requests made to a provider on one day (YYYY-MM-DD, UTC). */
  usage(provider: string, day: string): number {
    const row = this.db.prepare("SELECT calls FROM data_usage WHERE provider = ? AND day = ?").get(provider, day) as
      | Row
      | undefined;
    return row ? Number(row.calls) : 0;
  }

  /** Counts `calls` more requests and returns the day's total. */
  addUsage(provider: string, day: string, calls: number): number {
    this.db
      .prepare(
        `INSERT INTO data_usage (provider, day, calls) VALUES (?, ?, ?)
         ON CONFLICT (provider, day) DO UPDATE SET calls = calls + excluded.calls`,
      )
      .run(provider, day, calls);
    return this.usage(provider, day);
  }

  close(): void {
    this.db.close();
  }
}

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

export interface Position {
  symbol: string;
  qty: number;
  avg_entry: number;
  price: number;
  market_value: number;
  weight_pct: number | null;
  unrealized_pl: number;
  unrealized_pl_pct: number;
}

export interface Portfolio {
  equity: number;
  cash: number;
  buying_power: number;
  day_change_pct: number | null;
  positions: Position[];
}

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
  symbol: string;
  side: "buy" | "sell";
  targetPct: number;
  qty: number;
  limitPrice: number;
  stopPrice: number | null;
  status: ProposalStatus;
  note: string | null;
  filledQty: number | null;
  fillPrice: number | null;
  verdict: {
    outcome: "approved" | "reduced" | "vetoed";
    resultingPct: number;
    checks: {
      rule: string;
      status: "pass" | "warn" | "reduce" | "fail";
      detail: string;
    }[];
  };
}

export interface MarketClock {
  open: boolean;
  next_open: string;
  next_close: string;
}

export interface DeskStatus {
  halted: boolean;
  /** Null when Alpaca's clock could not be read. */
  market: MarketClock | null;
  limits: {
    maxPositionPct: number;
    maxSectorPct: number;
    maxDailyDrawdownPct: number;
    earningsBlackoutDays: number;
  };
}

export interface DeskData {
  portfolio?: Portfolio;
  proposals?: Proposal[];
  status?: DeskStatus;
  /** Why the account could not be read, in the server's words. */
  error?: string;
  updatedAt?: Date;
  loading: boolean;
  refresh: () => void;
}

/** The account the page shows, for parts of the chat that need it, such as the order buttons. */
export const DeskDataContext = createContext<DeskData | undefined>(undefined);
export const useDesk = (): DeskData | undefined => useContext(DeskDataContext);

async function read<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      text && text.length < 200
        ? text
        : `The desk server answered ${response.status}.`,
    );
  }
  return (await response.json()) as T;
}

const POLL_MS = 10_000;

/** The account, the proposals and the limits, read again every ten seconds while the tab shows. */
export function useDeskData(): DeskData {
  const [data, setData] = useState<Omit<DeskData, "refresh">>({
    loading: true,
  });
  const running = useRef(false);

  const refresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setData((current) => ({ ...current, loading: true }));
    Promise.allSettled([
      read<Portfolio>("/api/portfolio"),
      read<Proposal[]>("/api/proposals"),
      read<DeskStatus>("/api/status"),
    ]).then(([portfolio, proposals, status]) => {
      running.current = false;
      const failed = [portfolio, proposals, status].find(
        (result) => result.status === "rejected",
      );
      setData((current) => ({
        // What was read last stays on screen when one read fails.
        portfolio:
          portfolio.status === "fulfilled"
            ? portfolio.value
            : current.portfolio,
        proposals:
          proposals.status === "fulfilled"
            ? proposals.value
            : current.proposals,
        status: status.status === "fulfilled" ? status.value : current.status,
        error:
          failed?.status === "rejected"
            ? failed.reason instanceof TypeError
              ? "Cannot reach the desk server."
              : String((failed.reason as Error).message)
            : undefined,
        updatedAt: failed ? current.updatedAt : new Date(),
        loading: false,
      }));
    });
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return { ...data, refresh };
}

export const HISTORY_RANGES = ["1D", "1W", "1M", "3M", "1Y", "ALL"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

export interface EquityHistory {
  range: HistoryRange;
  /** Oldest first: Unix seconds and the account's equity then. */
  points: { t: number; equity: number }[];
  /** The equity the change is measured from. */
  base: number;
}

/**
 * The account's equity over `range`, read again when the range changes and each
 * time `version` does (the panel passes the time the account was last read).
 */
export function useEquityHistory(
  range: HistoryRange,
  version: number,
): EquityHistory | undefined {
  const [history, setHistory] = useState<EquityHistory>();
  // Read again at most once a minute for the same range: the account polls every ten seconds.
  const minute = Math.floor(version / 60_000);
  useEffect(() => {
    let current = true;
    read<EquityHistory>(`/api/portfolio/history?range=${range}`).then(
      (value) => current && setHistory(value),
      () =>
        current &&
        setHistory((kept) => (kept?.range === range ? kept : undefined)),
    );
    return () => {
      current = false;
    };
  }, [range, minute]);
  return history?.range === range ? history : undefined;
}

import { useEffect, useRef, useState } from "react";
import {
  HISTORY_RANGES,
  useEquityHistory,
  type DeskData,
  type HistoryRange,
  type Position,
  type Proposal,
  type ProposalStatus,
} from "./desk-data";
import { EquityChart } from "./EquityChart";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const usdWhole = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
});
const dayAndClock = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "+1.25%" or "−0.40%": the sign is written, so the colour is never the only cue. */
const signedPct = (value: number): string =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}%`;
const tone = (value: number): string =>
  value > 0 ? "acct__up" : value < 0 ? "acct__down" : "";

const STATUS: Record<ProposalStatus, { label: string; tag: string }> = {
  // Until it is placed or expires. The page cannot tell a declined card from an unanswered one.
  pending: { label: "Proposed", tag: "desk-tag--info" },
  submitting: { label: "Sending", tag: "desk-tag--info" },
  submitted: { label: "At the broker", tag: "desk-tag--info" },
  filled: { label: "Filled", tag: "desk-tag--success" },
  partially_filled: { label: "Partly filled", tag: "desk-tag--success" },
  vetoed: { label: "Vetoed", tag: "desk-tag--error" },
  failed: { label: "Failed", tag: "desk-tag--error" },
  expired: { label: "Expired", tag: "" },
};

/** The one line under a proposal that says why: the veto, the cut, the fill or the failure. */
function reason(proposal: Proposal): string | null {
  const details = (status: string) =>
    proposal.verdict.checks
      .filter((check) => check.status === status)
      .map((check) => check.detail)
      .join(" ");
  if (proposal.status === "vetoed") return proposal.note ?? details("fail");
  if (proposal.status === "failed") return proposal.note;
  if (proposal.status === "filled" || proposal.status === "partially_filled") {
    return proposal.fillPrice === null
      ? null
      : `Filled ${proposal.filledQty} at ${usd.format(proposal.fillPrice)}.`;
  }
  return details("reduce") || details("warn") || null;
}

function Positions({ positions }: { positions: Position[] }) {
  if (positions.length === 0) {
    return <p className="acct__empty">No positions yet.</p>;
  }
  return (
    <div className="acct__table-wrap">
      <table className="acct__table">
        <thead>
          <tr>
            <th scope="col">Stock</th>
            <th scope="col">Shares</th>
            <th scope="col">Value</th>
            <th scope="col">Gain</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((position) => (
            <tr key={position.symbol}>
              <td>
                <span className="acct__symbol">{position.symbol}</span>
              </td>
              <td>{position.qty}</td>
              <td>
                {usdWhole.format(position.market_value)}
                {position.weight_pct !== null && (
                  <span className="acct__sub">
                    {position.weight_pct.toFixed(1)}% of equity
                  </span>
                )}
              </td>
              <td className={tone(position.unrealized_pl_pct)}>
                {signedPct(position.unrealized_pl_pct)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const RANGE_NAMES: Record<HistoryRange, { tab: string; since: string }> = {
  "1D": { tab: "1D", since: "Today" },
  "1W": { tab: "1W", since: "Past week" },
  "1M": { tab: "1M", since: "Past month" },
  "3M": { tab: "3M", since: "Past 3 months" },
  "1Y": { tab: "1Y", since: "Past year" },
  ALL: { tab: "All", since: "Since the account opened" },
};

/** "Today, 15:26" or "Dec 17, 13:54". */
function stamp(iso: string): string {
  const date = new Date(iso);
  return new Date().toDateString() === date.toDateString()
    ? `Today, ${clock.format(date)}`
    : dayAndClock.format(date);
}

function Proposals({ proposals }: { proposals: Proposal[] }) {
  if (proposals.length === 0) {
    return (
      <p className="acct__empty">
        No proposals yet. Press Find trades, or ask the desk about a stock.
      </p>
    );
  }
  return (
    <ul className="acct__proposals">
      {proposals.map((proposal) => {
        const status = STATUS[proposal.status] ?? {
          label: proposal.status,
          tag: "",
        };
        const why = reason(proposal);
        return (
          <li key={proposal.id} className="acct__proposal">
            <div className="acct__proposal-top">
              <span className="acct__proposal-title">
                {proposal.side === "buy" ? "Buy" : "Sell"}{" "}
                {proposal.qty > 0 ? `${proposal.qty} ` : ""}
                {proposal.symbol}
              </span>
              <span className={`desk-tag ${status.tag}`}>{status.label}</span>
            </div>
            <p className="acct__proposal-meta">
              Limit {usd.format(proposal.limitPrice)}
              {proposal.stopPrice !== null &&
                ` · Stop ${usd.format(proposal.stopPrice)}`}
              {proposal.status !== "vetoed" &&
                ` · ${proposal.verdict.resultingPct}% of equity`}
            </p>
            {why && <p className="acct__proposal-note">{why}</p>}
            <p className="acct__proposal-when">{stamp(proposal.createdAt)}</p>
          </li>
        );
      })}
    </ul>
  );
}

interface Props {
  data: DeskData;
  /** On a narrow screen the panel is a drawer. */
  open: boolean;
  onClose: () => void;
}

export function AccountPanel({ data, open, onClose }: Props) {
  const { portfolio, proposals, status, error, updatedAt } = data;
  const closeButton = useRef<HTMLButtonElement>(null);
  const [range, setRange] = useState<HistoryRange>("1M");
  const [showPositions, setShowPositions] = useState(false);
  const history = useEquityHistory(range, updatedAt?.getTime() ?? 0);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const invested = portfolio ? portfolio.equity - portfolio.cash : 0;
  const last = history?.points.at(-1)?.equity;
  const change =
    history && last !== undefined ? last - history.base : undefined;
  const changePct =
    change !== undefined && history!.base > 0
      ? (change / history!.base) * 100
      : undefined;
  const positions = portfolio?.positions.length ?? 0;

  return (
    <aside
      className={`acct${open ? " acct--open" : ""}`}
      aria-label="Paper account"
    >
      <header className="acct__header">
        <h2>Paper account</h2>
        <button
          type="button"
          className="desk-btn desk-btn--icon"
          onClick={data.refresh}
          aria-label="Refresh the account"
          title={updatedAt ? `Updated ${clock.format(updatedAt)}` : "Refresh"}
        >
          <i
            className={
              data.loading ? "ri-refresh-line acct__spin" : "ri-refresh-line"
            }
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          ref={closeButton}
          className="desk-btn desk-btn--icon acct__close"
          onClick={onClose}
          aria-label="Close the account panel"
        >
          <i className="ri-close-line" aria-hidden="true" />
        </button>
      </header>

      <div className="acct__scroll">
        {error && (
          <p className="acct__alert" role="alert">
            {error}
          </p>
        )}
        {status?.halted && (
          <p className="acct__alert acct__alert--warning" role="status">
            Trading is halted (TRADING_HALTED=1). Every order is vetoed.
          </p>
        )}

        {portfolio ? (
          <section className="acct__summary">
            <div className="acct__label">Total equity</div>
            <div className="acct__equity">{usd.format(portfolio.equity)}</div>
            <div className="acct__change">
              {change !== undefined ? (
                <span className={tone(change)}>
                  <i
                    className={
                      change < 0
                        ? "ri-arrow-right-down-line"
                        : "ri-arrow-right-up-line"
                    }
                    aria-hidden="true"
                  />{" "}
                  {change < 0 ? "−" : "+"}
                  {usd.format(Math.abs(change))} (
                  {changePct !== undefined
                    ? signedPct(changePct).replace(/^[+−]/, "")
                    : "n/a"}
                  )
                </span>
              ) : (
                <span>&nbsp;</span>
              )}
              <span className="acct__since">{RANGE_NAMES[range].since}</span>
            </div>

            <EquityChart history={history} />

            <div className="acct__ranges" role="group" aria-label="Chart range">
              {HISTORY_RANGES.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="acct__range"
                  aria-pressed={range === value}
                  onClick={() => setRange(value)}
                >
                  {RANGE_NAMES[value].tab}
                </button>
              ))}
            </div>

            <dl className="acct__rows">
              <div className="acct__row">
                <dt>Cash</dt>
                <dd>{usd.format(portfolio.cash)}</dd>
              </div>
              <div className="acct__row">
                <dt>Invested</dt>
                <dd>
                  {portfolio.equity > 0
                    ? `${((invested / portfolio.equity) * 100).toFixed(1)}%`
                    : "n/a"}
                </dd>
              </div>
              <div className="acct__row">
                <dt>Today</dt>
                <dd className={tone(portfolio.day_change_pct ?? 0)}>
                  {portfolio.day_change_pct === null
                    ? "n/a"
                    : signedPct(portfolio.day_change_pct)}
                </dd>
              </div>
              <div className="acct__row">
                <dt>Positions</dt>
                <dd>
                  <button
                    type="button"
                    className="acct__disclose"
                    aria-expanded={showPositions}
                    onClick={() => setShowPositions((value) => !value)}
                    aria-label={`${positions} positions: ${showPositions ? "hide" : "show"} them`}
                  >
                    {positions}
                    <i className="ri-arrow-right-s-line" aria-hidden="true" />
                  </button>
                </dd>
              </div>
            </dl>
            {showPositions ? (
              <Positions positions={portfolio.positions} />
            ) : null}
          </section>
        ) : (
          !error && <p className="desk-notice">Reading the account…</p>
        )}

        {proposals && (
          <section className="acct__section">
            <div className="acct__section-head">
              <h3>Trade proposals</h3>
              <span className="acct__count">{proposals.length}</span>
            </div>
            <Proposals proposals={proposals} />
          </section>
        )}

        {status && (
          <p className="acct__limits">
            Limits set in code: {status.limits.maxPositionPct}% per stock,{" "}
            {status.limits.maxSectorPct}% per industry, no buys after a{" "}
            {status.limits.maxDailyDrawdownPct}% daily loss or within{" "}
            {status.limits.earningsBlackoutDays} days before earnings.
          </p>
        )}
      </div>
    </aside>
  );
}

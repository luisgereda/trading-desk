import { useId, useMemo, useState } from "react";
import type { AIMarkdownCodeBlockProps } from "@stream-io/stream-agents-react";
import { TeamCallDialog } from "./call/TeamCall";
import { TeamCall } from "./call/team-call";
import { money } from "./charts/shared";
import { useReplyText } from "./reply-text";
import { useDesk } from "./desk-data";
import {
  checkOrder,
  placeOrder,
  type CheckedOrder,
  type PlacedOrder,
  type Side,
} from "./orders";

/** The language of the block the desk ends a verdict with. */
export const TRADE_LANGUAGE = "desk-trade";

type Verdict = "buy" | "sell" | "hold" | "avoid";

interface Suggestion {
  symbol: string;
  verdict: Verdict;
  /** For a buy, the size the desk suggests; for a sell, the weight to sell down to. */
  pct: number | null;
  stop: number | null;
}

const LINE =
  /^\s*([A-Z][A-Z0-9.-]{0,9})\s+(buy|sell|hold|avoid)\b(?:\s+(\d+(?:\.\d+)?)\s*%)?(?:\s+stop\s+\$?(\d+(?:\.\d+)?))?/i;

/** Reads the lines of a `desk-trade` block; a line still being written is left out. */
export function parseTrades(data: string): Suggestion[] {
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const line of data.split("\n")) {
    const match = LINE.exec(line);
    if (!match) continue;
    const symbol = match[1].toUpperCase();
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    out.push({
      symbol,
      verdict: match[2].toLowerCase() as Verdict,
      pct: match[3] === undefined ? null : Number(match[3]),
      stop: match[4] === undefined ? null : Number(match[4]),
    });
  }
  return out;
}

const VERDICT_TAG: Record<Verdict, string> = {
  buy: "desk-tag--success",
  sell: "desk-tag--error",
  hold: "",
  avoid: "desk-tag--warning",
};

const pctText = (value: number): string =>
  `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

/**
 * The Buy and Sell buttons under a verdict. The desk suggests; the owner sets the
 * size, the risk rules in code check it, and only "Place order" reaches the broker.
 */
export function TradeBlock({ data, fallback }: AIMarkdownCodeBlockProps) {
  const trades = useMemo(() => parseTrades(data), [data]);
  const [open, setOpen] = useState<{ symbol: string; side: Side } | null>(null);
  const brief = useReplyText();
  const [call, setCall] = useState<TeamCall | null>(null);
  if (trades.length === 0) return data.trim() ? null : <>{fallback}</>;
  const symbols = trades.map((trade) => trade.symbol);

  // The call starts here, on the click, not in an effect a double mount would repeat.
  const callTheTeam = () => {
    const next = new TeamCall(symbols, brief || data);
    setCall(next);
    void next.start();
  };

  return (
    <section className="trade" aria-label="Act on the verdict">
      <header className="trade__head">
        <span className="trade__title">
          <i className="ri-exchange-dollar-line" aria-hidden="true" /> Act on
          the verdict
        </span>
        <span className="trade__head-tools">
          <button
            type="button"
            className="desk-btn desk-btn--secondary trade__call"
            onClick={callTheTeam}
            disabled={call !== null}
          >
            <i className="ri-phone-line" aria-hidden="true" />
            Discuss on a call
          </button>
          <span className="desk-tag desk-tag--paper">Paper</span>
        </span>
      </header>
      {call ? (
        <TeamCallDialog
          call={call}
          symbols={symbols}
          onClose={() => setCall(null)}
        />
      ) : null}
      <ul className="trade__rows">
        {trades.map((trade) => {
          const active = open?.symbol === trade.symbol ? open.side : null;
          return (
            <li key={trade.symbol} className="trade__row">
              <div className="trade__line">
                <span className="trade__symbol viz-mono">{trade.symbol}</span>
                <span className={`desk-tag ${VERDICT_TAG[trade.verdict]}`}>
                  {trade.verdict[0].toUpperCase() + trade.verdict.slice(1)}
                </span>
                <span className="trade__hint">{hint(trade)}</span>
                <span className="trade__actions">
                  {(["buy", "sell"] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      className={`desk-btn ${
                        trade.verdict === side
                          ? "desk-btn--primary"
                          : "desk-btn--secondary"
                      }`}
                      aria-expanded={active === side}
                      onClick={() =>
                        setOpen(
                          active === side
                            ? null
                            : { symbol: trade.symbol, side },
                        )
                      }
                    >
                      {side === "buy" ? "Buy" : "Sell"}
                    </button>
                  ))}
                </span>
              </div>
              {active && (
                <OrderForm
                  key={active}
                  trade={trade}
                  side={active}
                  onClose={() => setOpen(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function hint(trade: Suggestion): string {
  if (trade.verdict === "buy" && trade.pct !== null) {
    return (
      `Desk suggests ${pctText(trade.pct)} of equity` +
      (trade.stop !== null ? ` · stop ${money(trade.stop)}` : "")
    );
  }
  if (trade.verdict === "sell") {
    return trade.pct
      ? `Desk suggests selling down to ${pctText(trade.pct)}`
      : "Desk suggests closing it";
  }
  return "No trade suggested";
}

type Step =
  | { at: "form"; error?: string }
  | { at: "checking" }
  | { at: "checked"; result: CheckedOrder; error?: string }
  | { at: "placing"; result: CheckedOrder }
  | { at: "placed"; result: CheckedOrder; placed: PlacedOrder }
  | { at: "declined"; result: CheckedOrder };

/** The size the owner sets, then what the risk rules said, then the order card. */
function OrderForm({
  trade,
  side,
  onClose,
}: {
  trade: Suggestion;
  side: Side;
  onClose: () => void;
}) {
  const desk = useDesk();
  const id = useId();
  const buying = side === "buy";
  const equity = desk?.portfolio?.equity;
  const maxPct = desk?.status?.limits.maxPositionPct ?? 5;
  const held = desk?.portfolio?.positions.find(
    (p) => p.symbol === trade.symbol,
  );
  const heldPct = held?.weight_pct ?? 0;

  // Prefill only what the desk suggested for this side; otherwise the owner types it.
  const [size, setSize] = useState(() =>
    buying
      ? trade.verdict === "buy" && trade.pct !== null
        ? String(trade.pct)
        : ""
      : trade.verdict === "sell" && trade.pct !== null
        ? String(trade.pct)
        : "0",
  );
  const [stop, setStop] = useState(() =>
    buying && trade.verdict === "buy" && trade.stop !== null
      ? String(trade.stop)
      : "",
  );
  const [step, setStep] = useState<Step>({ at: "form" });

  const target = Number(size);
  const stopValue = stop.trim() === "" ? undefined : Number(stop);
  const sizeError =
    size.trim() === "" || !Number.isFinite(target)
      ? "Set a size."
      : buying && (target <= heldPct || target > maxPct)
        ? heldPct > 0
          ? `Between ${pctText(heldPct)} (what you hold) and ${pctText(maxPct)}.`
          : `Above 0% and at most ${pctText(maxPct)}.`
        : !buying && (target < 0 || target >= heldPct)
          ? `Below the ${pctText(heldPct)} you hold; 0% sells it all.`
          : stopValue !== undefined && !(stopValue > 0)
            ? "The stop must be a price above $0."
            : undefined;
  const cannotSell = !buying && !held;

  const check = async () => {
    setStep({ at: "checking" });
    try {
      const result = await checkOrder({
        symbol: trade.symbol,
        side,
        targetPct: target,
        stopPrice: buying ? stopValue : undefined,
        thesis:
          `Owner's ${side} from the Buy/Sell buttons, at ${pctText(target)} of equity. ` +
          `The desk's verdict was ${trade.verdict}` +
          (trade.pct !== null ? `, size ${pctText(trade.pct)}.` : "."),
      });
      setStep({ at: "checked", result });
    } catch (error) {
      setStep({ at: "form", error: (error as Error).message });
    }
    desk?.refresh();
  };

  const place = async (result: CheckedOrder) => {
    setStep({ at: "placing", result });
    try {
      const placed = await placeOrder(result.proposal_id);
      setStep({ at: "placed", result, placed });
    } catch (error) {
      setStep({ at: "checked", result, error: (error as Error).message });
    }
    desk?.refresh();
  };

  const verb = buying ? "Buy" : "Sell";
  const sent = (placed: PlacedOrder): boolean =>
    ["submitting", "submitted", "filled", "partially_filled"].includes(
      placed.status,
    );

  if (step.at === "form" || step.at === "checking") {
    const dollars =
      equity !== undefined && size.trim() !== "" && Number.isFinite(target)
        ? (Math.abs(target - heldPct) * equity) / 100
        : undefined;
    return (
      <form
        className="trade__panel"
        onSubmit={(event) => {
          event.preventDefault();
          if (!sizeError && !cannotSell) void check();
        }}
      >
        {cannotSell ? (
          <p className="trade__note">
            You hold no {trade.symbol}, so there is nothing to sell. This desk
            does not short.
          </p>
        ) : (
          <div className="trade__fields">
            <label className="trade__field" htmlFor={`${id}-size`}>
              <span>
                {buying ? "Position after the buy" : "Keep after the sale"}
              </span>
              <span className="trade__input">
                <input
                  id={`${id}-size`}
                  inputMode="decimal"
                  autoFocus
                  value={size}
                  onChange={(event) => setSize(event.target.value)}
                  aria-describedby={`${id}-size-help`}
                  aria-invalid={size !== "" && sizeError !== undefined}
                />
                <span aria-hidden="true">% of equity</span>
              </span>
              <small id={`${id}-size-help`}>
                {sizeError && size !== ""
                  ? sizeError
                  : buying
                    ? `${dollars !== undefined ? `About ${money(dollars)}. ` : ""}Most ${pctText(maxPct)}${heldPct > 0 ? `; you hold ${pctText(heldPct)}` : ""}.`
                    : `You hold ${pctText(heldPct)}${dollars !== undefined ? `; this sells about ${money(dollars)}` : ""}. 0% sells it all.`}
              </small>
            </label>
            {buying && (
              <label className="trade__field" htmlFor={`${id}-stop`}>
                <span>Stop (optional)</span>
                <span className="trade__input">
                  <span aria-hidden="true">$</span>
                  <input
                    id={`${id}-stop`}
                    inputMode="decimal"
                    value={stop}
                    onChange={(event) => setStop(event.target.value)}
                  />
                </span>
                <small>Kept with the proposal, not sent to the broker.</small>
              </label>
            )}
          </div>
        )}
        {step.at === "form" && step.error && (
          <p className="trade__error" role="alert">
            {step.error}
          </p>
        )}
        <div className="trade__buttons">
          <button
            type="submit"
            className="desk-btn desk-btn--primary"
            disabled={
              cannotSell || sizeError !== undefined || step.at === "checking"
            }
          >
            {step.at === "checking"
              ? "Checking the risk rules…"
              : "Check the risk rules"}
          </button>
          <button type="button" className="desk-btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  const { result } = step;
  const notes = result.rules.filter((rule) => rule.status !== "pass");
  // A veto's summary only repeats its reasons, which the list below shows.
  const headline =
    result.outcome === "vetoed"
      ? `${verb} ${trade.symbol} was not allowed.`
      : result.summary;
  const outcomeTag =
    result.outcome === "vetoed"
      ? ["desk-tag--error", "Vetoed"]
      : result.outcome === "reduced"
        ? ["desk-tag--warning", "Reduced"]
        : ["desk-tag--success", "Passed the risk rules"];

  return (
    <div className="trade__panel" aria-live="polite">
      <p className="trade__result">
        <span className={`desk-tag ${outcomeTag[0]}`}>{outcomeTag[1]}</span>
        <span>{headline}</span>
      </p>
      {notes.length > 0 && (
        <ul className="trade__rules">
          {notes.map((rule) => (
            <li
              key={rule.rule}
              className={`trade__rule trade__rule--${rule.status}`}
            >
              {rule.detail}
            </li>
          ))}
        </ul>
      )}

      {result.outcome === "vetoed" ? (
        <div className="trade__buttons">
          <button
            type="button"
            className="desk-btn desk-btn--secondary"
            onClick={() => setStep({ at: "form" })}
          >
            Change the size
          </button>
          <button type="button" className="desk-btn" onClick={onClose}>
            Close
          </button>
        </div>
      ) : step.at === "placed" ? (
        <p
          className={`trade__done ${sent(step.placed) ? "" : "trade__done--bad"}`}
        >
          <i
            className={
              sent(step.placed)
                ? "ri-checkbox-circle-line"
                : "ri-error-warning-line"
            }
            aria-hidden="true"
          />
          {step.placed.message}
        </p>
      ) : step.at === "declined" ? (
        <p className="trade__done trade__done--muted">
          Not placed. The proposal expires on its own.
        </p>
      ) : (
        <div className="trade__card">
          <p className="trade__card-title">Place this paper order?</p>
          <p className="trade__card-text">
            {verb} {result.qty} {trade.symbol}, limit{" "}
            {money(result.limit_price)}. It goes to the Alpaca paper account. No
            real money moves.
          </p>
          {step.at === "checked" && step.error && (
            <p className="trade__error" role="alert">
              {step.error}
            </p>
          )}
          <div className="trade__buttons">
            <button
              type="button"
              className="desk-btn desk-btn--primary"
              disabled={step.at === "placing"}
              onClick={() => void place(result)}
            >
              {step.at === "placing" ? "Placing…" : "Place order"}
            </button>
            <button
              type="button"
              className="desk-btn desk-btn--secondary"
              disabled={step.at === "placing"}
              onClick={() => setStep({ at: "declined", result })}
            >
              Don't place
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

import { useState } from "react";
import type { AIMarkdownCodeBlockProps } from "@stream-io/stream-agents-react";
import { dayShort, deltaClass, signedPct, useDeskRead } from "./shared";

interface Fund {
  symbol: string;
  name: string;
  change_pct: { d1: number | null; d5: number | null; d20: number | null; d60: number | null };
  trend: "up" | "down" | "mixed";
}

interface Overview {
  as_of: string;
  regime: "favourable" | "mixed" | "poor";
  benchmarks: Fund[];
  sectors: Fund[];
  breadth: { all: { stocks: number; above_sma50_pct: number; above_sma200_pct: number } };
  scanned: number;
}

const REGIME: Record<Overview["regime"], { label: string; tag: string; icon: string }> = {
  favourable: { label: "Favourable for buying", tag: "desk-tag--success", icon: "ri-arrow-right-up-line" },
  mixed: { label: "Mixed", tag: "desk-tag--warning", icon: "ri-subtract-line" },
  poor: { label: "Poor for buying", tag: "desk-tag--error", icon: "ri-arrow-right-down-line" },
};
const TREND: Record<Fund["trend"], string> = { up: "Uptrend", down: "Downtrend", mixed: "No clear trend" };

/**
 * A fenced `market-overview` block in a reply: the index funds, how many stocks
 * hold their averages, and the sectors' 20-day changes. All from the desk server.
 */
export function MarketOverviewBlock({ data, fallback }: AIMarkdownCodeBlockProps) {
  const loaded = useDeskRead<Overview>("/api/market");
  // The block takes no text. One with text is something else, shown as it was written.
  if (data.trim().length > 40) return <>{fallback}</>;
  if (loaded.state === "failed") {
    return (
      <div className="viz-card viz-card--note" role="note">
        No market overview: {loaded.reason}
      </div>
    );
  }
  if (loaded.state === "loading") {
    return (
      <div className="viz-card viz-card--loading" style={{ minHeight: 420 }} aria-busy="true">
        Loading the market overview…
      </div>
    );
  }
  return <MarketOverview overview={loaded.data} />;
}

function MarketOverview({ overview }: { overview: Overview }) {
  const [focused, setFocused] = useState<string | null>(null);
  const regime = REGIME[overview.regime];
  const { above_sma50_pct: above50, above_sma200_pct: above200 } = overview.breadth.all;

  // One scale for every bar, with zero where the two directions meet.
  const moves = overview.sectors.map((sector) => sector.change_pct.d20 ?? 0);
  const low = Math.min(0, ...moves);
  const high = Math.max(0, ...moves);
  const span = high - low || 1;
  const zero = ((0 - low) / span) * 100;
  const detail = overview.sectors.find((sector) => sector.symbol === focused);

  return (
    <figure className="viz-card mk">
      <figcaption className="mk__head">
        <span className="mk__title">Market overview</span>
        <span className={`desk-tag ${regime.tag}`}>
          <i className={regime.icon} aria-hidden="true" />
          {regime.label}
        </span>
        <span className="mk__asof">close, {dayShort(overview.as_of)}</span>
      </figcaption>

      <div className="mk__tiles">
        {overview.benchmarks.map((fund) => (
          <div key={fund.symbol} className="mk__tile">
            <div className="mk__tile-label">
              {fund.name} <span className="viz-mono">{fund.symbol}</span>
            </div>
            <div className={`mk__tile-value ${deltaClass(fund.change_pct.d20)}`}>
              {signedPct(fund.change_pct.d20, 1)}
            </div>
            <div className="mk__tile-note">20 days · {TREND[fund.trend]}</div>
          </div>
        ))}
      </div>

      <div className="mk__breadth">
        <div className="mk__breadth-top">
          <span className="mk__breadth-label">Stocks above their 50-day average</span>
          <span className="mk__breadth-value">{above50}%</span>
        </div>
        <div
          className="mk__meter"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={above50}
          aria-label="Share of stocks above their 50-day average"
        >
          <span style={{ width: `${above50}%` }} />
        </div>
        <div className="mk__breadth-note">
          {above200}% are above their 200-day average. {overview.scanned} large US and European stocks scanned.
        </div>
      </div>

      <div className="mk__sectors">
        <div className="mk__sectors-title">US sectors, change over 20 days</div>
        <ul className="mk__bars">
          {overview.sectors.map((sector) => {
            const move = sector.change_pct.d20 ?? 0;
            const length = (Math.abs(move) / span) * 100;
            return (
              <li
                key={sector.symbol}
                className="mk__row"
                tabIndex={0}
                onPointerEnter={() => setFocused(sector.symbol)}
                onPointerLeave={() => setFocused(null)}
                onFocus={() => setFocused(sector.symbol)}
                onBlur={() => setFocused(null)}
              >
                <span className="mk__row-name" title={sector.name}>
                  {sector.name}
                </span>
                <span className="mk__track">
                  <span className="mk__zero" style={{ left: `${zero}%` }} />
                  <span
                    className={move >= 0 ? "mk__bar mk__bar--up" : "mk__bar mk__bar--down"}
                    style={
                      move >= 0
                        ? { left: `${zero}%`, width: `${length}%` }
                        : { left: `${zero - length}%`, width: `${length}%` }
                    }
                  />
                </span>
                <span className="mk__row-value">{signedPct(sector.change_pct.d20, 1)}</span>
              </li>
            );
          })}
        </ul>
        <div className="mk__detail" role="status">
          {detail
            ? `${detail.name} (${detail.symbol}): ${signedPct(detail.change_pct.d5, 1)} over 5 days, ` +
              `${signedPct(detail.change_pct.d20, 1)} over 20, ${signedPct(detail.change_pct.d60, 1)} over 60. ${TREND[detail.trend]}.`
            : "Point at a sector, or tab to it, for its 5, 20 and 60-day changes."}
        </div>
      </div>

      <details className="viz-table">
        <summary>Show the figures as a table</summary>
        <div className="viz-table__scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">Fund</th>
                <th scope="col">5 days</th>
                <th scope="col">20 days</th>
                <th scope="col">60 days</th>
                <th scope="col">Trend</th>
              </tr>
            </thead>
            <tbody>
              {[...overview.benchmarks, ...overview.sectors].map((fund) => (
                <tr key={fund.symbol}>
                  <td>
                    {fund.name} ({fund.symbol})
                  </td>
                  <td>{signedPct(fund.change_pct.d5, 1)}</td>
                  <td>{signedPct(fund.change_pct.d20, 1)}</td>
                  <td>{signedPct(fund.change_pct.d60, 1)}</td>
                  <td>{TREND[fund.trend]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

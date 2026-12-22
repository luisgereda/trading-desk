import { useMemo, useState } from "react";
import type { AIMarkdownCodeBlockProps } from "@stream-io/stream-agents-react";
import {
  dayLong,
  dayShort,
  deltaClass,
  monthOf,
  niceTicks,
  priceFormat,
  shares,
  signedPct,
  useDeskRead,
  useWidth,
} from "./shared";

interface Point {
  t: string;
  c: number;
  v: number;
  sma50: number | null;
  sma200: number | null;
}

interface ChartData {
  symbol: string;
  name: string;
  /** USD for a US listing; a European listing's own currency, such as EUR or GBX. */
  currency?: string;
  as_of: string;
  range: Range;
  points: Point[];
  stats: {
    close: number;
    change_pct: { d1: number | null; d20: number | null; d60: number | null };
    rsi14: number | null;
    support: number | null;
    resistance: number | null;
    high_52w: number;
    low_52w: number;
  };
}

type Range = "3m" | "6m" | "1y";
const RANGE_LABEL: Record<Range, string> = { "3m": "3 months", "6m": "6 months", "1y": "1 year" };

/** What the agent wrote in the block: a ticker, and perhaps a range. Anything else is not a chart. */
function parse(text: string): { symbol: string; range: Range } | null {
  const [first, second, ...rest] = text.trim().split(/\s+/);
  if (!first || rest.length > 0 || !/^[A-Za-z][A-Za-z.]{0,5}$|^[A-Za-z0-9][A-Za-z0-9-]{0,11}\.[A-Za-z]{1,5}$/.test(first)) return null;
  if (second !== undefined && second !== "3m" && second !== "6m" && second !== "1y") return null;
  return { symbol: first.toUpperCase(), range: second ?? "6m" };
}

// Plot geometry, in CSS pixels.
const LEFT = 56;
const RIGHT = 12;
const TOP = 8;
const PRICE_H = 176;
const GAP = 14;
const VOLUME_H = 36;
const AXIS_H = 22;
const HEIGHT = TOP + PRICE_H + GAP + VOLUME_H + AXIS_H;

/**
 * A fenced `stock-chart` block in a reply: the price, its two averages and the
 * volume. The agent writes only the ticker; every figure comes from the desk server.
 */
export function StockChartBlock({ data, fallback }: AIMarkdownCodeBlockProps) {
  const asked = useMemo(() => parse(data), [data]);
  const loaded = useDeskRead<ChartData>(
    asked ? `/api/chart/${asked.symbol}?range=${asked.range}` : null,
  );
  if (!asked) return <>{fallback}</>;
  if (loaded.state === "failed") {
    return (
      <div className="viz-card viz-card--note" role="note">
        No chart for <span className="viz-mono">{asked.symbol}</span>: {loaded.reason}
      </div>
    );
  }
  if (loaded.state === "loading") {
    return (
      <div className="viz-card viz-card--loading" style={{ minHeight: HEIGHT + 150 }} aria-busy="true">
        Loading the <span className="viz-mono">{asked.symbol}</span> chart…
      </div>
    );
  }
  return <StockChart chart={loaded.data} />;
}

function StockChart({ chart }: { chart: ChartData }) {
  const { money, moneyWhole } = priceFormat(chart.currency);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const { points, stats } = chart;
  const last = points.length - 1;

  const plotW = Math.max(120, width - LEFT - RIGHT);
  const x = (index: number): number => LEFT + (last === 0 ? plotW / 2 : (index / last) * plotW);

  const { y, ticks, volumeH } = useMemo(() => {
    const values = points
      .flatMap((point) => [point.c, point.sma50, point.sma200])
      .filter((value): value is number => value !== null);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const pad = (high - low || high * 0.02) * 0.08;
    const min = low - pad;
    const max = high + pad;
    const maxVolume = Math.max(...points.map((point) => point.v), 1);
    return {
      y: (value: number): number => TOP + PRICE_H - ((value - min) / (max - min)) * PRICE_H,
      ticks: niceTicks(min, max, 5).filter((tick) => tick > min && tick < max),
      volumeH: (value: number): number => (value / maxVolume) * VOLUME_H,
    };
  }, [points]);

  /** An SVG path through the days that have a value; a gap where one is missing. */
  const line = (pick: (point: Point) => number | null): string => {
    let path = "";
    let drawing = false;
    points.forEach((point, index) => {
      const value = pick(point);
      if (value === null) {
        drawing = false;
        return;
      }
      path += `${drawing ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
      drawing = true;
    });
    return path;
  };

  // One label per month, dropped where two would touch.
  const months: { index: number; label: string }[] = [];
  points.forEach((point, index) => {
    if (index === 0 || point.t.slice(0, 7) === points[index - 1]!.t.slice(0, 7)) return;
    const previous = months.at(-1);
    if (!previous || x(index) - x(previous.index) >= 44) months.push({ index, label: monthOf(point.t) });
  });

  const volumeTop = TOP + PRICE_H + GAP;
  const volumeBase = volumeTop + VOLUME_H;
  const barW = Math.max(1, Math.min(24, plotW / points.length - 1));
  const wholeDollars = stats.close >= 1000;
  const tickLabel = (value: number): string =>
    wholeDollars || Number.isInteger(value) ? moneyWhole(value) : money(value);

  const pointAt = (clientX: number, bounds: DOMRect): number =>
    Math.max(0, Math.min(last, Math.round(((clientX - bounds.left - LEFT) / plotW) * last)));
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") return setActive(null);
    const from = active ?? last;
    const to =
      event.key === "ArrowLeft"
        ? from - 1
        : event.key === "ArrowRight"
          ? from + 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (to === null) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(last, to)));
  };

  const shown = active === null ? null : points[active]!;
  const tipOnLeft = active !== null && x(active) > LEFT + plotW * 0.6;
  const summary =
    `${chart.name}, daily close over ${RANGE_LABEL[chart.range]} to ${dayLong(chart.as_of)}: ` +
    `last ${money(stats.close)}, ${signedPct(stats.change_pct.d20)} over 20 days.`;

  return (
    <figure className="viz-card sc">
      <figcaption className="sc__head">
        <div className="sc__title">
          <span className="viz-mono sc__symbol">{chart.symbol}</span>
          {chart.name.toUpperCase() !== chart.symbol && <span className="sc__name">{chart.name}</span>}
        </div>
        <div className="sc__price">
          <span className="sc__close">{money(stats.close)}</span>
          <span className="sc__asof">close, {dayShort(chart.as_of)}</span>
        </div>
      </figcaption>

      <dl className="sc__stats">
        <Stat label="1 day" value={signedPct(stats.change_pct.d1)} tone={deltaClass(stats.change_pct.d1)} />
        <Stat label="20 days" value={signedPct(stats.change_pct.d20)} tone={deltaClass(stats.change_pct.d20)} />
        <Stat label="60 days" value={signedPct(stats.change_pct.d60)} tone={deltaClass(stats.change_pct.d60)} />
        <Stat label="RSI (14)" value={stats.rsi14 === null ? "n/a" : String(stats.rsi14)} />
        <Stat label="Support" value={stats.support === null ? "none found" : money(stats.support)} />
        <Stat label="Resistance" value={stats.resistance === null ? "none found" : money(stats.resistance)} />
      </dl>

      <ul className="sc__legend" aria-label="Lines on the chart">
        <LegendItem lineClass="sc__close-line" label="Close" />
        <LegendItem lineClass="sc__avg50" label="50-day average" />
        <LegendItem lineClass="sc__avg200" label="200-day average" />
      </ul>

      <div
        ref={ref}
        className="sc__plot"
        tabIndex={0}
        role="group"
        aria-label={`${summary} Use the left and right arrow keys to read each day.`}
        onKeyDown={onKey}
        onFocus={() => setActive((current) => current ?? last)}
        onBlur={() => setActive(null)}
        onPointerMove={(event) => setActive(pointAt(event.clientX, event.currentTarget.getBoundingClientRect()))}
        onPointerLeave={() => setActive(null)}
      >
        {width > 0 && (
          <svg width={width} height={HEIGHT} role="img" aria-label={summary}>
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={LEFT} x2={LEFT + plotW} y1={y(tick)} y2={y(tick)} className="viz-grid" />
                <text x={LEFT - 8} y={y(tick)} dy="0.32em" textAnchor="end" className="viz-tick">
                  {tickLabel(tick)}
                </text>
              </g>
            ))}

            <path d={line((point) => point.sma200)} className="sc__avg200" fill="none" />
            <path d={line((point) => point.sma50)} className="sc__avg50" fill="none" />
            <path d={line((point) => point.c)} className="sc__close-line" fill="none" />
            <circle cx={x(last)} cy={y(points[last]!.c)} r="4" className="sc__dot" />

            <text x={LEFT - 8} y={volumeBase} dy="-0.25em" textAnchor="end" className="viz-tick">
              Volume
            </text>
            {points.map((point, index) => {
              const height = Math.max(1, volumeH(point.v));
              return (
                <rect
                  key={point.t}
                  x={x(index) - barW / 2}
                  y={volumeBase - height}
                  width={barW}
                  height={height}
                  className={index === active ? "sc__volume sc__volume--active" : "sc__volume"}
                />
              );
            })}
            <line x1={LEFT} x2={LEFT + plotW} y1={volumeBase} y2={volumeBase} className="viz-axis" />

            {months.map((month) => (
              <text key={month.index} x={x(month.index)} y={HEIGHT - 6} textAnchor="middle" className="viz-tick">
                {month.label}
              </text>
            ))}

            {shown && active !== null && (
              <g pointerEvents="none">
                <line x1={x(active)} x2={x(active)} y1={TOP} y2={volumeBase} className="viz-crosshair" />
                {shown.sma200 !== null && (
                  <circle cx={x(active)} cy={y(shown.sma200)} r="3.5" className="sc__dot sc__dot--avg200" />
                )}
                {shown.sma50 !== null && (
                  <circle cx={x(active)} cy={y(shown.sma50)} r="3.5" className="sc__dot sc__dot--avg50" />
                )}
                <circle cx={x(active)} cy={y(shown.c)} r="4" className="sc__dot" />
              </g>
            )}
          </svg>
        )}

        {shown && active !== null && (
          <div
            className="viz-tip"
            style={tipOnLeft ? { right: width - x(active) + 12 } : { left: x(active) + 12 }}
            role="status"
          >
            <div className="viz-tip__title">{dayLong(shown.t)}</div>
            <TipRow value={money(shown.c)} label="Close" lineClass="sc__close-line" />
            <TipRow
              value={shown.sma50 === null ? "n/a" : money(shown.sma50)}
              label="50-day average"
              lineClass="sc__avg50"
            />
            <TipRow
              value={shown.sma200 === null ? "n/a" : money(shown.sma200)}
              label="200-day average"
              lineClass="sc__avg200"
            />
            <TipRow value={shares(shown.v)} label="Shares traded" />
          </div>
        )}
      </div>

      <details className="viz-table">
        <summary>Show the figures as a table</summary>
        <div className="viz-table__scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Close</th>
                <th scope="col">50-day avg</th>
                <th scope="col">200-day avg</th>
                <th scope="col">Shares</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((point) => (
                <tr key={point.t}>
                  <td>{dayShort(point.t)}</td>
                  <td>{money(point.c)}</td>
                  <td>{point.sma50 === null ? "n/a" : money(point.sma50)}</td>
                  <td>{point.sma200 === null ? "n/a" : money(point.sma200)}</td>
                  <td>{shares(point.v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

function Stat({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="sc__stat">
      <dt>{label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}

function LegendItem({ lineClass, label }: { lineClass: string; label: string }) {
  return (
    <li>
      <svg width="20" height="8" aria-hidden="true">
        <line x1="0" y1="4" x2="20" y2="4" className={lineClass} />
      </svg>
      {label}
    </li>
  );
}

function TipRow({ value, label, lineClass }: { value: string; label: string; lineClass?: string }) {
  return (
    <div className="viz-tip__row">
      {lineClass ? (
        <svg width="14" height="8" aria-hidden="true">
          <line x1="0" y1="4" x2="14" y2="4" className={lineClass} />
        </svg>
      ) : (
        <span className="viz-tip__nokey" />
      )}
      <span className="viz-tip__value">{value}</span>
      <span className="viz-tip__label">{label}</span>
    </div>
  );
}

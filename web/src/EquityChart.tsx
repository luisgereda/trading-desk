import { useId, useState } from "react";
import { useWidth } from "./charts/shared";
import type { EquityHistory } from "./desk-data";

const HEIGHT = 120;
const PAD_TOP = 8;
const PAD_BOTTOM = 8;

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const dayFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * The account's equity as one blue line over a light fill, with a dashed line at the
 * value the change is measured from. Hovering or touching reads a point.
 */
export function EquityChart({
  history,
}: {
  history: EquityHistory | undefined;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number>();
  const gradient = useId();
  const points = history?.points ?? [];

  if (!history || points.length < 2 || width === 0) {
    return (
      <div
        ref={ref}
        className="equity-chart equity-chart--empty"
        style={{ height: HEIGHT }}
      >
        {history && points.length < 2 ? (
          <span>Not enough history for this range yet.</span>
        ) : null}
      </div>
    );
  }

  const values = points.map((p) => p.equity).concat(history.base);
  let min = Math.min(...values);
  let max = Math.max(...values);
  // A flat line sits in the middle rather than on an edge.
  const pad = max === min ? Math.max(1, max * 0.005) : (max - min) * 0.08;
  min -= pad;
  max += pad;
  const x = (i: number) => (i / (points.length - 1)) * (width - 8) + 4;
  const y = (v: number) =>
    PAD_TOP + (1 - (v - min) / (max - min)) * (HEIGHT - PAD_TOP - PAD_BOTTOM);
  const line = points
    .map(
      (p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.equity).toFixed(1)}`,
    )
    .join("");
  const area = `${line}L${x(points.length - 1).toFixed(1)},${HEIGHT}L${x(0).toFixed(1)},${HEIGHT}Z`;
  const last = points.at(-1)!;
  const intraday = history.range === "1D" || history.range === "1W";
  const at = hover === undefined ? undefined : points[hover];

  const pick = (clientX: number, element: Element) => {
    const left = element.getBoundingClientRect().left;
    const i = Math.round(
      ((clientX - left - 4) / (width - 8)) * (points.length - 1),
    );
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  };

  const first = points[0]!;
  const label = `Equity from ${usd.format(first.equity)} to ${usd.format(last.equity)} over the range.`;

  return (
    <div ref={ref} className="equity-chart" style={{ height: HEIGHT }}>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={label}
        onPointerMove={(event) => pick(event.clientX, event.currentTarget)}
        onPointerDown={(event) => pick(event.clientX, event.currentTarget)}
        onPointerLeave={() => setHover(undefined)}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#005fff" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#005fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line
          className="equity-chart__base"
          x1={0}
          x2={width}
          y1={y(history.base)}
          y2={y(history.base)}
        />
        <path d={area} fill={`url(#${gradient})`} />
        <path className="equity-chart__line" d={line} />
        {at ? (
          <>
            <line
              className="equity-chart__cross"
              x1={x(hover!)}
              x2={x(hover!)}
              y1={0}
              y2={HEIGHT}
            />
            <circle
              className="equity-chart__dot"
              cx={x(hover!)}
              cy={y(at.equity)}
              r={4}
            />
          </>
        ) : (
          <circle
            className="equity-chart__dot"
            cx={x(points.length - 1)}
            cy={y(last.equity)}
            r={4}
          />
        )}
      </svg>
      {at ? (
        <div
          className="equity-chart__tip"
          style={{ left: Math.min(Math.max(x(hover!), 64), width - 64) }}
          aria-hidden="true"
        >
          <strong>{usd.format(at.equity)}</strong>
          <span>
            {(intraday ? timeFormat : dayFormat).format(new Date(at.t * 1000))}
          </span>
        </div>
      ) : null}
    </div>
  );
}

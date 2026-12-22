// The chat's chart blocks on a page of their own, at http://127.0.0.1:5173/charts-preview.html.
// For working on the charts without asking the agent anything. Not part of the build.
// Pick the blocks with ?blocks=NVDA,ASML%201y,market (default below).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@stream-io/stream-agents-react/styles.css";
import "../styles.css";
import "./charts.css";
import { MarketOverviewBlock } from "./MarketOverview";
import { StockChartBlock } from "./StockChart";

const asked = new URLSearchParams(location.search).get("blocks") ?? "market,NVDA,ASML 1y,SAP.DE,not a ticker!";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* The class the chat puts on a reply, so the charts meet the same styles here as there. */}
    <main className="str-agents__streaming-message" style={{ maxWidth: 792, margin: "0 auto", padding: 16 }}>
      {asked.split(",").map((block) =>
        block.trim() === "market" ? (
          <MarketOverviewBlock key={block} data="today" fallback={<pre>today</pre>} />
        ) : (
          <StockChartBlock key={block} data={block} fallback={<pre>{block}</pre>} />
        ),
      )}
    </main>
  </StrictMode>,
);

---
description: find trades now, run the routine: scan the market, research the best three in full, and suggest a size for each buy the owner can order
---
Use this when the owner asks you to find trades, or sends the message of the page's "Find trades" button. It ends with a verdict and a suggested size for each, which the owner can order with the buttons, or with a clear statement that nothing qualified today.

1. Scan and shortlist, exactly as steps 1, 3, 4 and 5 of the ideas skill say: `market_scan` (region `all` unless the owner named one, limit 10) and `get_portfolio` at the same time, then the five highest scores, then `ask_fundamentals_analyst` and `ask_news_analyst` on all five at the same time, then choose three. Keep every report as it was returned: step 2 reuses them.

   Apply this before taking the five: only stocks the broker can trade qualify here: a US ticker, or a European listing whose `trade_as` is not null. For the latter, research and suggest the `trade_as` ticker, in dollars; name the home listing once. Leave out a European candidate with `trade_as` null and say it is analysis only.

2. Research the three, all at the same time:
   - `technical_report` for each.
   - Then `ask_bull` and `ask_bear` for each, both with the same message: the ticker, the technical report, the fundamentals report and the news report as they were returned, and the current position if there is one. Do not summarise.

3. Decide each one as step 3 of the research skill says: buy, hold or avoid. A point counts only if a report supports it.

4. Size each buy:
   - 3% of equity, or 2% when the scan's regime is poor.
   - Never above 5%, and never more than three buys in one run.
   - A stock already held: only what tops it up to that size.

5. Answer in this order:
   - One line on the market: the regime and the one or two figures behind it, and that this is a momentum screen, not a forecast.
   - A `market-overview` block.
   - A small table: ticker, company, verdict, size suggested.
   - For each of the three, strongest first: the verdict and why in two or three lines, the strongest point from the other side, the entry, stop and what would prove it wrong, and a `stock-chart` block.
   - The two left out at step 1, in one line.
   - What was missing: any step that failed.
   - Last, the `desk-trade` block: one line per stock of the three, with the size you suggest for each buy.

If no stock gets a buy verdict, say so plainly, name the closest one and what it would need to show, and stop: do not lower the bar to have something to suggest. If the scan fails, say so and stop.

---
description: evaluate whether to buy, sell or hold a stock, using the analysts and the bull and bear researchers, and end with the verdict the owner can act on
---
Follow these steps in order for the ticker asked about.

1. Gather, at the same time where you can:
   - `technical_report` for the ticker.
   - `get_portfolio`, to see what is already held.
   - `ask_fundamentals_analyst`: send the ticker.
   - `ask_news_analyst`: send the ticker and ask for catalysts, risks, upcoming events and mood over the last 7 days.

2. Debate. Call `ask_bull` and `ask_bear`. Send both the same message: the ticker, the technical report as it was returned, the fundamentals report as it was returned, the news report as it was returned, and the current position in that ticker if there is one. They see nothing else, so leave nothing out and do not summarise.

3. Decide. Weigh the two cases against the reports. A point counts only if a report supports it. If the bull and bear disagree on a fact, check it against the reports and say who was right.

4. Answer with the thesis:
   - Verdict: buy, hold, avoid or sell.
   - Target size as a percentage of account equity, never above 5%.
   - Entry, stop, and the level or event that would prove the thesis wrong.
   - The strongest point from the side you did not take, and why it did not change the verdict.
   - What data was missing.
   - A `stock-chart` block for the ticker, after the verdict line.

5. End the answer with the `desk-trade` block, as the instructions' "Orders" section says: one line for the ticker with your verdict, and for a buy the size and stop you suggest. For a European home listing, use its US listing if the tool results name one, and leave the block out if there is none. The owner orders with the buttons; you propose and place nothing.

If a step fails, carry on with what you have and say which step is missing.

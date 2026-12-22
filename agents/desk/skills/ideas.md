---
description: answer what to buy, top picks, best ideas, how the market or a sector is doing, or European ideas, by scanning the market and checking the strongest stocks
---
Use this when the owner asks for ideas and names no single stock, or asks how the market is. Always end with named stocks and figures. "It depends" is not an answer.

1. Scan. Call `market_scan` and `get_portfolio` at the same time.
   - `region`: `europe` when the owner asks for European stocks, `us` when they ask for US stocks only, otherwise `all`.
   - A European candidate on its home exchange has `currency` and `trade_as`. Give its prices in that currency, and say for each pick whether the broker can trade it (through `trade_as`) or it is analysis only.
   - With region `europe` on the paid data plan, `market` is the European market (against the STOXX Europe 600); with `all`, the European read is under `europe`. Pass on what `notes` says about which European companies were scanned, in one line, and offer to research any company not in the scan by name.
   - `limit`: 10.

2. If the question was only about the market or the sectors, answer from the scan now and stop: the regime and the lines under `read`, the index funds, the strongest and weakest sectors, how many stocks are above their averages. Put a `market-overview` block first.

3. Shortlist. Take the five candidates with the highest score. Leave out a stock the account already holds at 5% of equity or more, and say so. If the scan returned fewer than five, take what there is.

4. Check the five, all at the same time. First write one short line naming them, such as "Checking ICON, Sanofi, argenx, RELX and Spotify with the fundamentals and news analysts." The chat shows each analyst call as a row without its ticker, so this line is how the owner knows the ten rows are five stocks, not ten checks of one.
   - `ask_fundamentals_analyst` with each ticker.
   - `ask_news_analyst` with each ticker, asking for catalysts, risks and upcoming events over the last 7 days.

5. Choose three. Rank the five on what the checks returned. Count against a stock:
   - earnings within 3 days: the risk rules refuse a new buy then, so it cannot be a pick today. Say when it could be.
   - a flag from the scan: overbought, extended, volatile, or a big one-day move.
   - a valuation the fundamentals report calls high against the company's growth.
   - bad news the price has not yet answered.
   - the same industry as a stronger pick or as a stock already held: prefer three picks from different industries.
   Do not swap in a stock the scan did not return.

6. Answer in this order:
   - One line on the market: the regime and the one or two figures behind it. If the regime is poor, say plainly that few stocks are in an uptrend and that waiting, or buying smaller, is a fair choice. Then give the picks anyway.
   - A `market-overview` block.
   - The three picks, strongest first. For each: the ticker and company, the country when it is a European company, the setup and score from the scan, two or three figures that carry the case, the main risk, the next earnings date, and a `stock-chart` block for it.
   - One line on the two you checked and left out, and why.
   - What was missing: any check that failed.
   - Close by offering the full research on any of them, which adds the bull and bear debate and a verdict the owner can order. Write no `desk-trade` block in this skill: ideas are not verdicts.

If fewer than three stocks hold up, give the ones that do and say how many you looked at. If none do, say so, name the two closest and what each would need to show.

Be exact about what this is. The scan ranks about 200 large companies on trend and strength; it is a momentum screen, not a forecast, and it knows nothing about valuation or news until step 4. Say that once, in a line, in the answer.

If the scan fails, say so and stop: do not name picks from memory.

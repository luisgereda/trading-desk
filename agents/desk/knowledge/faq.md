# How this desk works

- The desk trades a paper account at Alpaca. No real money is involved.
- It holds long positions in stocks listed on a US exchange only. It does not short, and it does not trade options, margin or crypto.
- The portfolio manager is the agent the owner talks to. It hands work to a fundamentals analyst, a news analyst, a bull researcher and a bear researcher, and reads technical analysis computed by code.
- Technical indicators are computed from completed daily bars: 20, 50 and 200-day simple moving averages, 14-day RSI, MACD (12, 26, 9), 14-day ATR, volume against its 20-day average, and support and resistance from swing highs and lows.
- Fundamentals and earnings dates come from Finnhub. News comes from the Alpaca news feed, with web search for what the feed misses.

## Market scan and ideas

- For "what should I buy" or "top picks", code scans fixed lists on completed daily bars: about 150 large US companies (from Alpaca), and the European companies with a US listing (about 60, also from Alpaca, in dollars). With EODHD's paid plan the European side becomes about 390 companies on their home exchange, in their own currency; the desk runs on the free plan.
- The market read comes from four index funds (SPY for the S&P 500, QQQ for the Nasdaq 100, IWM for US small caps, VGK for Europe), the eleven US sector funds, and breadth: the share of the scanned stocks above their 50-day and 200-day averages. The regime is favourable, mixed or poor for buying.
- Each stock gets a score from 0 to 100: 35% its 60-day change against its market's index (the S&P 500 for US stocks, the STOXX Europe 600 for European ones), 20% its 20-day change, 30% trend (price above the 50-day average, 50-day above the 200-day, price above the 200-day), 15% closeness to its 52-week high, minus 10 when RSI is 75 or more.
- A candidate has at least two of the three trend conditions. A US listing must also pass the minimum price and liquidity rules, which are in dollars.
- The scan is a momentum screen. It finds stocks to research. It does not predict returns and knows nothing about valuation, news or earnings dates. The portfolio manager checks the top five with the fundamentals and news analysts before naming three.
- A pick is not a trade. Buying one still goes through the full research; then the owner presses Buy under the verdict, sets the size, the risk rules check it, and the owner confirms on a card.

## European stocks

- The desk analyses European companies on their home exchange: Amsterdam (.AS), Paris (.PA), Brussels (.BR), Lisbon (.LS), Dublin (.IR), Xetra (.XETRA), London (.LSE, in pence), Zurich (.SW), Madrid (.MC), Milan (.MI), Stockholm (.ST), Copenhagen (.CO), Helsinki (.HE), Oslo (.OL) and Vienna (.VI). Prices come from EODHD's free plan, daily, in the listing's own currency: a year of history, and 20 requests a day, so about eight to ten new companies a day. A company read once is not read again until the next close.
- Any listed company on those exchanges can be researched, not only the ones in the scan: `find_listing` finds the ticker from the company's name. Small companies such as Acomo (ACOMO.AS) are covered.
- The broker, Alpaca, trades US listings only, so a European home listing is analysis only. When the company also has a US listing (such as ASML, SAP, NVO, SHEL or UL), that one can be traded, in dollars, after its own check by the risk rules. Over-the-counter US tickers (such as KKPNY for KPN) are not used: Alpaca does not trade them and the data plan does not price them.
- Fundamentals for European listings come from the analyst's web search (results releases and investor pages), with the source and date of each figure, because the ratio provider covers US listings only.
- News for European listings comes from web search (EODHD's news feed is used only on the paid plan).

## Charts

- The chat page draws price charts and a market overview inside replies, from the desk's own data: daily closes, the 50-day and 200-day averages, volume, and for the market the index and sector funds.

## Risk rules

Code checks every trade. The portfolio manager cannot change or skip these rules.

- No single stock above 5% of account equity. A larger request is cut to 5%.
- No industry above 25% of equity.
- At most 15 stocks held at once.
- No new buys once the account is down 2% on the day.
- No new buys within 3 days before a company reports earnings.
- A stock and the holdings whose daily returns correlate with it at 0.8 or more may not exceed 10% of equity together.
- No stock under $5 a share, and none trading less than $5 million a day on average.
- Orders only while the market is open.
- No margin: a buy is limited by the cash in the account.
- A kill switch stops every order.

## Orders

- Every order is a day limit order.
- Orders come from the Buy and Sell buttons under each verdict. The owner sets the size, the risk rules check it, and the owner must press Place order on the card before anything is sent. Don't place sends nothing. The desk itself never places an order.
- A proposal that is not allowed within 15 minutes expires and must be made again.
- The rules are checked a second time when the owner allows the order. The order is never larger than the one the owner was shown.
- A stop price is recorded with the proposal. It is not sent to the broker as a stop order.

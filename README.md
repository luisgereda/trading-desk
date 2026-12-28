# Trading desk (paper)

A personal research desk on [Stream Agents](https://getstream.io/agents/docs/). You chat with a portfolio manager agent. It reads technical analysis computed by code, asks a fundamentals analyst and a news analyst, has a bull and a bear researcher argue the trade, and gives a verdict. Under each verdict you get **Buy** and **Sell** buttons: you choose the size, risk rules written in code check it, and you confirm before anything is sent.

It trades an Alpaca **paper** account only. The server refuses to start on any other broker URL.

## How it looks

![Asking whether NVIDIA is worth buying: the analysts research it, debate it on a call, give a verdict, then you challenge it on a team call](docs/call.gif)

Ask about a stock and the desk gets its analysts on a call: each reports from their own office, then all five meet to decide. Then you can challenge the verdict on a call with them.

| | |
|---|---|
| ![Bull speaking on the research call](docs/screenshots/video-call.png) | ![The decision call with all five agents](docs/screenshots/decision-call.png) |
| The research call: each analyst reports back. | The decision call: News, Fundamentals, Bull and Bear argue the trade. |
| ![A verdict with its chart and the Buy form](docs/screenshots/buy-sell.png) | ![Talking to the Bull directly](docs/screenshots/talk-to-an-analyst.png) |
| The verdict with its chart, and Buy/Sell under it: you type the size, the risk rules check it. | Click an analyst to talk to them directly. |

### Discuss a verdict on a call

![A team call about NVDA: News speaking, the others stepped out, the transcript beside them](docs/screenshots/team-call.png)

Under each verdict, **Discuss on a call** opens a Stream Video call with the desk team. Desk joins first. Tap an analyst to bring them in and talk to them: only the one with the blue ring hears you, and the one speaking moves. Each agent is a voice agent on its own call. They know the verdict and the debate, and what was said on the call so far. They never place orders; that stays with the Buy/Sell buttons. An agent nobody talks to steps out after about a minute, and **Bring back** calls it again.

The demo (1 min) is [`docs/demo.mp4`](docs/demo.mp4): the team researches NVIDIA, debates it on the decision call, gives a verdict, and then you challenge that verdict on a team call. GitHub doesn't play videos stored in a repo, so download it to watch.

## What you can ask

| Question | What happens |
|---|---|
| "What are your top 3 to buy today?" | Code scans about 200 stocks, the agent checks the five strongest with the fundamentals and news analysts, and names three, each with a chart. |
| "How is the market?" | The market overview: index funds, sectors, and how many stocks are above their averages. |
| "European ideas" | The same scan over European companies with a US listing. |
| "Should I buy NVDA?" | Full research on one stock: analysts, bull and bear, a verdict, then Buy and Sell buttons under it. |
| "What is in the account?" | Equity, cash and positions from Alpaca. |
| **Find trades** button (top bar) | The trades routine (`agents/desk/skills/trades.md`): the scan, full research with bull and bear on the best three, and a suggested size for each buy verdict (3% of equity each, 2% when the market read is poor), with Buy and Sell buttons under each. The button is off while the desk is answering. |

## The market scan

`market_scan` runs in code on completed daily bars, over the list in `server/src/market/universe.ts`: about 150 large US companies and about 50 European companies with a US listing.

- The market read uses SPY, QQQ, IWM and VGK, the eleven US sector funds, and the share of scanned stocks above their 50-day and 200-day averages. It is favourable, mixed or poor for buying.
- Each stock is scored 0 to 100: 35% its 60-day change against the S&P 500, 20% its 20-day change, 30% trend, 15% closeness to its 52-week high, minus 10 when RSI is 75 or more.
- It is a momentum screen. It finds stocks to research and predicts nothing. A pick is not a trade: buying one still goes through research, the risk rules and your confirmation.

## European stocks

European companies are covered in two ways, both free.

- **The scan** reads about 60 European companies through their US listings (ASML, SAP, NVO, SHEL, UL, ING, PHG, ARGX…), from Alpaca, in dollars. They can be traded. The list is `EUROPE_US_LISTINGS`, derived from `EUROPE_HOME` in `server/src/market/universe.ts`.
- **Research on any company listed in Europe**, one at a time, with daily prices from [EODHD](https://eodhd.com)'s free plan (`EODHD_API_KEY` in `.env`). Tickers are written CODE.EXCHANGE: `KPN.AS`, `ACOMO.AS`, `SAP.XETRA`, `MC.PA`, `ULVR.LSE` (pence), `NESN.SW`; fifteen exchanges are known (`server/src/market/listings.ts`). `find_listing` finds the ticker from a company's name. Technicals and charts use EODHD prices in the local currency; news and fundamentals come from the analysts' web search. These listings are analysis only: Alpaca cannot trade them, and the server refuses orders for them.
- **The free plan allows 20 requests a day and a year of history.** A new company costs two requests (search and prices); a company already read is not read again until the next close, because answers are saved in `server/data/desk.sqlite`. The count is kept there too, and `/api/status` shows it.
- **On a paid plan** (`EODHD_PLAN=paid`), the scan reads about 390 European companies on their home exchange instead (`EUROPE_HOME`: AEX/AMX, CAC 40, DAX, FTSE 100, SMI, IBEX, FTSE MIB, the Nordics, Belgium, Portugal, Ireland, Austria), measured against the STOXX Europe 600, and the news analyst also gets EODHD's news feed.
- Over-the-counter US tickers (KKPNY, ACNFF) are not used: Alpaca marks them not tradable and has no OTC prices on this plan. Yahoo Finance, Google Finance and Apple's Stocks app have no API the desk may use.
- `npm --prefix server run check:eodhd` checks the key with two requests.

## Charts in the chat

The agent writes a fenced block with a ticker, and the page draws the chart from the desk server's data. The agent never writes the numbers.

- ```` ```stock-chart ```` with `NVDA` or `NVDA 1y`: daily close, 50-day and 200-day averages, volume (`web/src/charts/StockChart.tsx`, data from `/api/chart/:symbol`).
- ```` ```market-overview ````: index funds, breadth and sector changes (`web/src/charts/MarketOverview.tsx`, data from `/api/market`).

Both are Markdown code-block plugins, registered in `web/src/App.tsx`. To work on them without asking the agent anything, open http://127.0.0.1:5173/charts-preview.html while `npm run web` is running.

## Run it

```sh
getstream init                 # once: link this folder to a Stream app
getstream env --target web     # once: writes the Stream key and secret to .env
# add the Alpaca paper keys and the Finnhub key to .env (see .env.example)

npm run agents:sync            # after changing anything under agents/
npm run server                 # tools worker + local API, on 127.0.0.1:8787
npm run web                    # chat and account panel, on http://127.0.0.1:5173
npm test                       # indicators, risk rules, order flow (fake broker)
```

Set `TRADING_HALTED=1` in `.env` and restart the server to stop every order.

## How an order happens

The agent never places orders; it has no tool for it. It ends each verdict with a `desk-trade` block (ticker, verdict, suggested size), which the page draws as a row with **Buy** and **Sell** buttons (`web/src/TradeBlock.tsx`).

1. You press **Buy** or **Sell** and type the size: the position you want after a buy, or what to keep after a sale, in % of equity.
2. **Check the risk rules** sends it to the server (`POST /api/proposals`). The server reads the account, prices, the industry and the next earnings date, runs the risk rules, and stores a proposal: passed, reduced or vetoed. Nothing is sent to Alpaca.
3. If it was not vetoed, the page asks you: **Place order** or **Don't place**. On **Place order**, the page calls the server with the proposal's id (`POST /api/proposals/:id/execute`). The server runs the rules again on fresh data and sends the stored proposal as a day limit order, never more shares than you were shown. A proposal can become an order once, and it expires after 15 minutes.

The limits are in `server/src/risk/config.ts`.

## Checks you can run

```sh
npm --prefix server run check:data -- NVDA       # what Alpaca and Finnhub return on your plans
npm --prefix server run check:scan               # the market scan on live data (add -- europe)
npm --prefix server run check:eodhd              # the EODHD key; -- --all reads every European listing
npm --prefix server run check:propose -- AAPL 4  # the risk rules on live data; sends nothing
getstream agents simulate desk                   # conversations in agents/desk/simulations
```

## Layout

| Path | What it holds |
|---|---|
| `agents/desk` | The portfolio manager you talk to. Hands work to the other agents. |
| `agents/fundamentals`, `news`, `bull`, `bear` | The specialists. |
| `server/src/tools` | Tools the worker hosts: `get_portfolio`, `technical_report`, `market_scan`, `find_listing`, `get_news`, `get_fundamentals`; also `propose_trade`, which no agent uses since the Buy/Sell buttons. |
| `server/src/market` | The stock list, the scan and its score, and the data behind the charts. No model involved. |
| `server/src/technical` | Indicators as plain arithmetic. No model involved. |
| `server/src/risk` | The risk rules and their limits. No model involved. |
| `server/src/trade` | Propose and execute: the only path to an order. |
| `server/src/broker`, `server/src/data` | Alpaca paper client; Finnhub client. |
| `server/src/db` | SQLite store: proposals, audit log, news read. The file is `server/data/desk.sqlite`. |
| `web/src` | React page: chat on `AgentSessionView`, the Buy/Sell rows under each verdict, the account panel. |
| `web/src/stage` | The analysts' video call and its replay. |
| `docs` | The demo video, the GIF and the screenshots in this README. |
| The art at the top level | The source art made with ChatGPT. |
| `web/src/charts` | The charts drawn inside replies, and their preview page. |
| `FEEDBACK.md` | Product gaps found while building, for the Agents team. |

## Not built yet

Different model providers for the bull and the bear, a monthly spend limit, memory and scheduled check-ins, CI, European shares on their home exchanges.

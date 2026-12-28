import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import {
  SocketClosedError,
  SocketSilentError,
  StreamAgents,
} from "@stream-io/stream-agents";
import {
  getClock,
  getEquityHistory,
  HISTORY_RANGES,
  type Clock,
  type HistoryRange,
} from "./broker/alpaca.js";
import {
  bringIn,
  CALL_AGENTS,
  CallGoneError,
  endCall,
  listen,
  startCall,
} from "./calls.js";
import { config } from "./config.js";
import { requestsToday, useStore } from "./data/eodhd.js";
import { ToolError } from "./errors.js";
import {
  chartData,
  marketOverview,
  type ChartRange,
} from "./market/service.js";
import { RISK } from "./risk/config.js";
import { portfolio, registerTools } from "./tools/index.js";
import { store, tradeDeps } from "./trade/deps.js";

// European prices and the day's EODHD request count live in the desk's database,
// so a restart neither forgets them nor spends the allowance again.
useStore(store);
import { europeanExchange } from "./market/listings.js";
import { execute, listProposals, propose } from "./trade/service.js";

// Reads STREAM_API_KEY and STREAM_API_SECRET from the environment.
const stream = new StreamAgents();
registerTools(stream);

/** Whether the market is open, read at most once a minute: the page asks every ten seconds. */
let clockRead: { at: number; clock: Clock } | undefined;
async function marketClock(): Promise<{
  open: boolean;
  next_open: string;
  next_close: string;
} | null> {
  try {
    if (!clockRead || Date.now() - clockRead.at > 60_000)
      clockRead = { at: Date.now(), clock: await getClock() };
    const { is_open, next_open, next_close } = clockRead.clock;
    return { open: is_open, next_open, next_close };
  } catch {
    return null;
  }
}

/** An order the owner asked for with the Buy or Sell button under a verdict. */
const OrderRequest = z.object({
  symbol: z.string().regex(/^[A-Z][A-Z0-9.-]{0,9}$/),
  side: z.enum(["buy", "sell"]),
  /** The weight the stock should have after the trade, in percent of equity; 0 with sell closes it. */
  target_pct: z.number().min(0).max(100),
  stop_price: z.number().positive().optional(),
  /** What the desk said, for the record. */
  thesis: z.string().min(1).max(800),
});

/** A team call about the verdict the owner is reading. */
const CallRequest = z.object({
  symbols: z.array(z.string().regex(/^[A-Z][A-Z0-9.-]{0,17}$/)).max(5),
  /** The desk's written answer, debate block included: every agent's brief. */
  brief: z.string().min(1).max(40_000),
});

async function readJson(req: IncomingMessage, limit = 4096): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RangeError("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const send = (res: ServerResponse, status: number, body: unknown): void => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type":
      typeof body === "string"
        ? "text/plain; charset=utf-8"
        : "application/json",
    "cache-control": "no-store",
  });
  res.end(text);
};

/**
 * The page's API. It listens on localhost only and sends no CORS headers, so a
 * page from another origin cannot read what it answers.
 */
const http = createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(
      req.url ?? "/",
      "http://localhost",
    );
    // A request for any other host name is another site pointing its name at this
    // machine (DNS rebinding); it gets nothing.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) {
      return send(res, 403, "Forbidden");
    }

    // The owner pressed "Place order" on the approval card. A browser only sends a
    // custom header across origins after a preflight, which this server never
    // answers, so no other site can trigger an order from the owner's browser.
    const executing = /^\/api\/proposals\/([\w-]{1,64})\/execute$/.exec(
      pathname,
    );
    if (executing && req.method === "POST") {
      if (req.headers["x-desk-request"] !== "1")
        return send(res, 403, "Forbidden");
      return send(res, 200, await execute(tradeDeps, executing[1]!));
    }
    // The owner pressed Buy or Sell under a verdict and set the size. The risk rules
    // run here, in code; nothing is sent to the broker until they press "Place order",
    // which posts to the execute route above with the id this returns.
    if (pathname === "/api/proposals" && req.method === "POST") {
      if (req.headers["x-desk-request"] !== "1")
        return send(res, 403, "Forbidden");
      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return send(res, 400, "The order request was not valid JSON.");
      }
      const order = OrderRequest.safeParse(body);
      if (!order.success)
        return send(
          res,
          400,
          "The order request is missing a ticker, a side or a size.",
        );
      const { symbol, side, target_pct, stop_price, thesis } = order.data;
      if (europeanExchange(symbol)) {
        return send(
          res,
          422,
          `${symbol} is a European home listing. The paper broker trades US listings only.`,
        );
      }
      try {
        return send(
          res,
          200,
          await propose(tradeDeps, {
            symbol,
            side,
            targetPct: target_pct,
            stopPrice: stop_price,
            thesis,
          }),
        );
      } catch (error) {
        if (error instanceof ToolError) return send(res, 422, error.message);
        throw error;
      }
    }
    // The team call about a verdict: the desk joins at once, an analyst when brought in.
    if (pathname === "/api/calls" && req.method === "POST") {
      if (req.headers["x-desk-request"] !== "1")
        return send(res, 403, "Forbidden");
      let body: unknown;
      try {
        body = await readJson(req, 64 * 1024);
      } catch {
        return send(
          res,
          400,
          "The call request was not valid JSON or was too long.",
        );
      }
      const asked = CallRequest.safeParse(body);
      if (!asked.success)
        return send(res, 400, "The call request needs the verdict's text.");
      return send(res, 200, await startCall(stream, asked.data));
    }
    const callAction = /^\/api\/calls\/([\w-]{1,64})\/(agents|end)$/.exec(
      pathname,
    );
    if (callAction && req.method === "POST") {
      if (req.headers["x-desk-request"] !== "1")
        return send(res, 403, "Forbidden");
      const [, callId, action] = callAction as unknown as [
        string,
        string,
        string,
      ];
      if (action === "end") {
        await endCall(callId, "owner");
        return send(res, 200, { ended: true });
      }
      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return send(res, 400, "The request was not valid JSON.");
      }
      const agent = z.object({ agent: z.enum(CALL_AGENTS) }).safeParse(body);
      if (!agent.success) return send(res, 400, "Say which agent to bring in.");
      try {
        return send(res, 200, {
          sessionId: await bringIn(stream, callId, agent.data.agent),
        });
      } catch (error) {
        if (error instanceof CallGoneError)
          return send(res, 410, error.message);
        throw error;
      }
    }
    if (req.method !== "GET") return send(res, 405, "Method not allowed");

    const callEvents = /^\/api\/calls\/([\w-]{1,64})\/events$/.exec(pathname);
    if (callEvents) {
      if (!listen(callEvents[1]!, res))
        return send(res, 410, "That call has ended.");
      return;
    }

    // What the charts in the chat draw. The agent writes only the ticker; the figures come from here.
    const chart = /^\/api\/chart\/([A-Za-z0-9][A-Za-z0-9.-]{0,17})$/.exec(
      pathname,
    );
    if (chart) {
      const asked = searchParams.get("range");
      const range: ChartRange = asked === "3m" || asked === "1y" ? asked : "6m";
      return send(res, 200, await chartData(chart[1]!.toUpperCase(), range));
    }
    if (pathname === "/api/market") {
      return send(res, 200, await marketOverview());
    }
    if (pathname === "/api/status") {
      return send(res, 200, {
        halted: config.tradingHalted,
        limits: RISK,
        market: await marketClock(),
        european_data: {
          provider: "EODHD",
          key_set: Boolean(config.eodhdKey),
          plan: config.eodhdPlan,
          requests_today: requestsToday(),
          requests_per_day: config.eodhdDailyCalls,
        },
      });
    }
    if (pathname === "/api/proposals") {
      return send(res, 200, listProposals(tradeDeps));
    }

    if (pathname === "/api/config") {
      // The API key is public; the secret never leaves this process.
      return send(res, 200, {
        apiKey: process.env.STREAM_API_KEY,
        userId: config.userId,
      });
    }
    if (pathname === "/api/agent-token") {
      const token = await stream.createUserToken(config.userId, {
        validitySeconds: 3600,
      });
      return send(res, 200, token);
    }
    if (pathname === "/api/portfolio/history") {
      const asked = (searchParams.get("range") ?? "1M").toUpperCase();
      const range = (HISTORY_RANGES as readonly string[]).includes(asked)
        ? (asked as HistoryRange)
        : "1M";
      return send(res, 200, await getEquityHistory(range));
    }
    if (pathname === "/api/portfolio") {
      return send(res, 200, await portfolio());
    }
    return send(res, 404, "Not found");
  } catch (error) {
    if (error instanceof ToolError) return send(res, 503, error.message);
    console.error(error);
    return send(res, 500, "Server error");
  }
});

const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop.abort();
    http.close();
  });
}

http.listen(config.port, "127.0.0.1", () => {
  console.log(
    `desk server on http://127.0.0.1:${config.port} (paper trading only)`,
  );
  if (!config.alpaca.keyId)
    console.warn("ALPACA_KEY_ID is not set: market tools will say so.");
  if (config.tradingHalted)
    console.warn("TRADING_HALTED=1: every order will be vetoed.");
});

// Hosts the tools for every session of every agent that names them, until stopped.
// The SDK redials a dropped socket a few times and then gives up, which ends
// `runDispatch` with an error: a night with the lid closed is enough. The desk then
// waits and starts it again, so the local API and the page stay up meanwhile.
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    stop.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

let redialIn = 2_000;
while (!stop.signal.aborted) {
  const started = Date.now();
  let why = "the router ended the connection";
  try {
    await stream.runDispatch(stop.signal);
  } catch (error) {
    if (stop.signal.aborted) break;
    // Only a lost connection is worth waiting out. A wrong key or a bad tool should stop the server.
    if (!(
      error instanceof SocketClosedError || error instanceof SocketSilentError
    ))
      throw error;
    why = error.message;
  }
  if (stop.signal.aborted) break;
  // It had been up for a while: this is a new outage, so start the waits over.
  if (Date.now() - started > 5 * 60_000) redialIn = 2_000;
  console.error(
    `The tools worker lost its connection (${why}). Trying again in ${redialIn / 1000} s.`,
  );
  await pause(redialIn);
  redialIn = Math.min(redialIn * 2, 60_000);
}

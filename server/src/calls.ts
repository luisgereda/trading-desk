/**
 * The team call: the owner talks to the desk and its analysts about one verdict, by voice.
 *
 * Stream Agents puts one agent on a call: a second agent joining a call pushes the first
 * off. So each agent here is a voice session on its own Stream Video call
 * (agent:<session id>), and the page joins all of them and shows them as one call, sending
 * the owner's microphone only to the agent who has the floor. The desk joins when the call
 * starts; an analyst joins the first time the owner brings them in.
 *
 * Every agent is briefed with the verdict and the written debate, plus what was said on the
 * call before it joined: agents on different calls do not hear each other.
 */
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { StreamAgents } from "@stream-io/stream-agents";

export const CALL_AGENTS = [
  "desk",
  "news",
  "fundamentals",
  "bull",
  "bear",
] as const;
export type CallAgent = (typeof CALL_AGENTS)[number];

const NAMES: Record<CallAgent, string> = {
  desk: "Desk",
  news: "News",
  fundamentals: "Fundamentals",
  bull: "Bull",
  bear: "Bear",
};

/** Ends a call nobody has spoken on for this long, so idle voice sessions stop costing. */
export const IDLE_MS = 2 * 60_000;
/** Ends any call after this long, whatever is happening on it. */
const MAX_MS = 30 * 60_000;

export type CallLine = {
  readonly at: string;
  /** "owner" for what the owner said to an agent, else the agent who spoke. */
  readonly speaker: CallAgent | "owner";
  /** For a line the owner said: the agent who had the floor and heard it. */
  readonly to?: CallAgent;
  readonly text: string;
};

export type CallEvent =
  | { readonly kind: "line"; readonly line: CallLine }
  | {
      readonly kind: "joined";
      readonly agent: CallAgent;
      readonly sessionId: string;
    }
  /** The agent's session ended on its own: the router ends a voice session that hears nobody. */
  | { readonly kind: "left"; readonly agent: CallAgent }
  | {
      readonly kind: "ended";
      readonly reason: "owner" | "idle" | "limit" | "error";
    };

type Session = Awaited<
  ReturnType<ReturnType<StreamAgents["agent"]>["sessions"]["create"]>
>;

type TeamCall = {
  readonly id: string;
  readonly symbols: readonly string[];
  readonly brief: string;
  readonly startedAt: number;
  lastActivity: number;
  readonly sessions: Map<CallAgent, Session>;
  readonly joining: Map<CallAgent, Promise<string>>;
  readonly lines: CallLine[];
  readonly listeners: Set<ServerResponse>;
  ended: boolean;
};

const calls = new Map<string, TeamCall>();

function instructionsFor(agent: CallAgent, call: TeamCall): string {
  const role = readFileSync(
    new URL(`../../agents/call_${agent}/instructions.md`, import.meta.url),
    "utf8",
  );
  const sofar = call.lines
    .map((l) =>
      l.speaker === "owner"
        ? `Owner (to ${NAMES[l.to ?? "desk"]}): ${l.text}`
        : `${NAMES[l.speaker]}: ${l.text}`,
    )
    .join("\n");
  return [
    role.trim(),
    "## The verdict under discussion",
    "The desk's written answer, with the analysts' debate in its desk-debate block:",
    call.brief,
    "## The call so far",
    sofar || "You are the first on the call.",
  ].join("\n\n");
}

function publish(call: TeamCall, event: CallEvent): void {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of call.listeners) res.write(data);
}

function record(call: TeamCall, line: CallLine): void {
  call.lines.push(line);
  call.lastActivity = Date.now();
  publish(call, { kind: "line", line });
}

/** Follows one agent's session: what the owner said to it and what it answered. */
function follow(call: TeamCall, agent: CallAgent, session: Session): void {
  void (async () => {
    try {
      for await (const event of session.events()) {
        if (call.ended) return;
        const { kind, text } = event as { kind?: string; text?: string };
        const said = (text ?? "").trim();
        if (kind === "heard" && said) {
          record(call, {
            at: new Date().toISOString(),
            speaker: "owner",
            to: agent,
            text: said,
          });
        } else if ((kind === "responded" || kind === "said") && said) {
          record(call, {
            at: new Date().toISOString(),
            speaker: agent,
            text: said,
          });
        } else if (kind === "speaking" || kind === "spoke") {
          call.lastActivity = Date.now();
        }
      }
    } catch {
      // The socket ended with an error: treated as the session having ended.
    }
    // The events end when the session does. If the call goes on, the agent stepped out:
    // the next bringIn opens a new session, briefed with the call so far.
    if (!call.ended && call.sessions.get(agent) === session) {
      call.sessions.delete(agent);
      publish(call, { kind: "left", agent });
    }
  })();
}

async function open(
  stream: StreamAgents,
  call: TeamCall,
  agent: CallAgent,
): Promise<string> {
  const session = await stream.agent(`call_${agent}`).sessions.create({
    start_voice: true,
    title: `Call about ${call.symbols.join(", ") || "the verdict"}: ${NAMES[agent]}`,
    instructions: instructionsFor(agent, call),
    keyterms: [...Object.values(NAMES), ...call.symbols],
    custom: { team_call: call.id, agent },
  });
  if (call.ended) {
    await session.close().catch(() => undefined);
    throw new Error("The call has ended.");
  }
  call.sessions.set(agent, session);
  call.lastActivity = Date.now();
  follow(call, agent, session);
  publish(call, { kind: "joined", agent, sessionId: session.id });
  return session.id;
}

export async function startCall(
  stream: StreamAgents,
  input: { symbols: readonly string[]; brief: string },
): Promise<{ id: string; desk: string }> {
  const call: TeamCall = {
    id: randomUUID(),
    symbols: input.symbols,
    brief: input.brief,
    startedAt: Date.now(),
    lastActivity: Date.now(),
    sessions: new Map(),
    joining: new Map(),
    lines: [],
    listeners: new Set(),
    ended: false,
  };
  calls.set(call.id, call);
  try {
    const desk = await bringIn(stream, call.id, "desk");
    return { id: call.id, desk };
  } catch (error) {
    await endCall(call.id, "error");
    throw error;
  }
}

/** Puts an agent on the call, once: asking again returns the same session. */
export async function bringIn(
  stream: StreamAgents,
  callId: string,
  agent: CallAgent,
): Promise<string> {
  const call = calls.get(callId);
  if (!call || call.ended) throw new CallGoneError();
  const on = call.sessions.get(agent);
  if (on) return on.id;
  let joining = call.joining.get(agent);
  if (!joining) {
    joining = open(stream, call, agent).finally(() =>
      call.joining.delete(agent),
    );
    call.joining.set(agent, joining);
  }
  return joining;
}

export async function endCall(
  callId: string,
  reason: "owner" | "idle" | "limit" | "error",
): Promise<void> {
  const call = calls.get(callId);
  if (!call || call.ended) return;
  call.ended = true;
  publish(call, { kind: "ended", reason });
  for (const res of call.listeners) res.end();
  call.listeners.clear();
  await Promise.all(
    [...call.sessions.values()].map((s) => s.close().catch(() => undefined)),
  );
  calls.delete(callId);
}

/** Streams a call's events to the page as server-sent events, starting with what was said. */
export function listen(callId: string, res: ServerResponse): boolean {
  const call = calls.get(callId);
  if (!call || call.ended) return false;
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  for (const [agent, session] of call.sessions)
    res.write(
      `data: ${JSON.stringify({ kind: "joined", agent, sessionId: session.id })}\n\n`,
    );
  for (const line of call.lines)
    res.write(`data: ${JSON.stringify({ kind: "line", line })}\n\n`);
  call.listeners.add(res);
  res.on("close", () => call.listeners.delete(res));
  return true;
}

export class CallGoneError extends Error {
  constructor() {
    super("That call has ended.");
  }
}

// Idle and overlong calls are ended here, so a closed tab never leaves agents running.
setInterval(() => {
  const now = Date.now();
  for (const call of calls.values()) {
    if (now - call.startedAt > MAX_MS) void endCall(call.id, "limit");
    else if (now - call.lastActivity > IDLE_MS) void endCall(call.id, "idle");
  }
}, 10_000).unref();

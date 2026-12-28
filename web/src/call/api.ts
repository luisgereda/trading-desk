/**
 * The team call's side of the desk server (server/src/calls.ts) and the Stream Video client
 * that joins the agents' calls.
 */
import { StreamVideoClient } from "@stream-io/video-client";
import type { AgentId } from "../stage/debate";

export type CallLine = {
  readonly at: string;
  readonly speaker: AgentId | "owner";
  /** For a line the owner said: the agent who had the floor and heard it. */
  readonly to?: AgentId;
  readonly text: string;
};

export type CallEvent =
  | { readonly kind: "line"; readonly line: CallLine }
  | {
      readonly kind: "joined";
      readonly agent: AgentId;
      readonly sessionId: string;
    }
  /** The agent's session ended on its own, as the router ends one that hears nobody. */
  | { readonly kind: "left"; readonly agent: AgentId }
  | {
      readonly kind: "ended";
      readonly reason: "owner" | "idle" | "limit" | "error";
    };

async function post<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-desk-request": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = (await response.text()).trim();
    let said = text;
    try {
      // The server answers errors as {"error": "..."}.
      said = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      // Not JSON: the text as it is.
    }
    throw new Error(said || `The desk server answered ${response.status}.`);
  }
  return (await response.json()) as T;
}

/** Starts the call: the desk's voice session, briefed with the verdict. */
export const startCall = (symbols: readonly string[], brief: string) =>
  post<{ id: string; desk: string }>("/api/calls", { symbols, brief });

/** Puts an analyst on the call; asking again returns the same session. */
export const bringIn = (callId: string, agent: AgentId) =>
  post<{ sessionId: string }>(`/api/calls/${callId}/agents`, { agent });

export const endCall = (callId: string) =>
  post<{ ended: true }>(`/api/calls/${callId}/end`);

export const callEvents = (callId: string): EventSource =>
  new EventSource(`/api/calls/${callId}/events`);

let video: Promise<StreamVideoClient> | undefined;

/** One Stream Video client for the page, signed in as the owner with the agents' token. */
export function videoClient(): Promise<StreamVideoClient> {
  video ??= (async () => {
    const response = await fetch("/api/config");
    if (!response.ok)
      throw new Error(`The desk server answered ${response.status}.`);
    const { apiKey, userId } = (await response.json()) as {
      apiKey: string;
      userId: string;
    };
    return new StreamVideoClient({
      apiKey,
      user: { id: userId },
      // The same token signs the owner in to Stream Agents and Stream Video.
      tokenProvider: async () => {
        const token = await fetch("/api/agent-token");
        if (!token.ok)
          throw new Error(
            `No token: the desk server answered ${token.status}.`,
          );
        return (await token.text()).trim();
      },
    });
  })().catch((error) => {
    video = undefined;
    throw error;
  });
  return video;
}

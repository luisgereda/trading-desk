/**
 * One team call about a verdict, outside React so a double mount cannot start it twice.
 *
 * Each agent is a voice session on its own Stream Video call (agent:<session id>); see
 * server/src/calls.ts for why. This joins every one of those calls from one video client,
 * plays all of them, and sends the owner's microphone only to the agent who has the floor.
 *
 * The microphone is captured once and published on every call as a steady track of its
 * own, through a gain: the floor's is open, the others' are silent. Turning a call's
 * microphone off and on instead republishes the track, and the agent stops hearing it.
 */
import { SfuModels, type Call } from "@stream-io/video-client";
import { AGENTS, type AgentId } from "../stage/debate";
import {
  bringIn,
  callEvents,
  endCall,
  startCall,
  videoClient,
  type CallEvent,
  type CallLine,
} from "./api";

export type Line = {
  readonly state: "off" | "joining" | "on" | "left" | "failed";
  readonly speaking: boolean;
};

export type TeamCallState = {
  readonly phase: "starting" | "live" | "ended" | "failed";
  /** What went wrong, said for the owner. */
  readonly error?: string;
  readonly endedBy?: "owner" | "idle" | "limit" | "error";
  readonly startedAt?: number;
  /** Who hears the owner's microphone. */
  readonly floor: AgentId;
  readonly muted: boolean;
  readonly ownerSpeaking: boolean;
  readonly agents: Readonly<Record<AgentId, Line>>;
  readonly lines: readonly CallLine[];
};

const OFF: Line = { state: "off", speaking: false };

export class TeamCall {
  private state: TeamCallState = {
    phase: "starting",
    floor: "desk",
    muted: false,
    ownerSpeaking: false,
    agents: Object.fromEntries(AGENTS.map((a) => [a.id, OFF])) as Record<
      AgentId,
      Line
    >,
    lines: [],
  };
  private readonly listeners = new Set<() => void>();
  private readonly calls = new Map<AgentId, Call>();
  private readonly audio = new Map<AgentId, HTMLAudioElement[]>();
  private readonly unwatch = new Map<AgentId, () => void>();
  /** Agents who lost the floor mid-sentence: heard until they finish it. */
  private readonly finishing = new Set<AgentId>();
  private events: EventSource | undefined;
  private mic:
    | {
        readonly ctx: AudioContext;
        readonly input: MediaStream;
        readonly source: MediaStreamAudioSourceNode;
      }
    | undefined;
  private readonly gains = new Map<AgentId, GainNode>();
  private callId: string | undefined;

  constructor(
    private readonly symbols: readonly string[],
    private readonly brief: string,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): TeamCallState => this.state;

  private set(change: Partial<TeamCallState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private setAgent(agent: AgentId, change: Partial<Line>): void {
    this.set({
      agents: {
        ...this.state.agents,
        [agent]: { ...this.state.agents[agent], ...change },
      },
    });
  }

  private get over(): boolean {
    return this.state.phase === "ended" || this.state.phase === "failed";
  }

  async start(): Promise<void> {
    if (import.meta.env.DEV)
      (window as unknown as { __teamCall: TeamCall }).__teamCall = this;
    // A closed tab ends the call at once rather than after two quiet minutes.
    window.addEventListener("pagehide", this.onPageHide);
    this.setAgent("desk", { state: "joining" });
    try {
      const { id, desk } = await startCall(this.symbols, this.brief);
      this.callId = id;
      this.follow(id);
      await this.join("desk", desk);
      this.set({ phase: "live", startedAt: Date.now() });
    } catch (error) {
      this.setAgent("desk", { state: "failed" });
      this.set({ phase: "failed", error: message(error) });
      await this.hangUp(Boolean(this.callId));
    }
  }

  /** Brings an analyst in on the first tap and gives them the floor; later taps only move the floor. */
  async talkTo(agent: AgentId): Promise<void> {
    if (this.over || !this.callId) return;
    const line = this.state.agents[agent];
    if (line.state === "on") return this.setFloor(agent);
    if (line.state === "joining") return;
    // Off, failed, or stepped out: a new session, briefed with the call so far.
    this.setAgent(agent, { state: "joining" });
    try {
      const { sessionId } = await bringIn(this.callId, agent);
      if (this.over) return;
      // Give the floor before joining, so the microphone opens on this call only.
      this.set({ floor: agent });
      await this.join(agent, sessionId);
      await this.routeMicrophone();
    } catch (error) {
      this.setAgent(agent, { state: "failed" });
      this.set({ error: `${nameOf(agent)} could not join: ${message(error)}` });
    }
  }

  async setFloor(agent: AgentId): Promise<void> {
    if (this.state.agents[agent].state !== "on") return;
    const before = this.state.floor;
    if (before !== agent && this.state.agents[before].speaking)
      this.finishing.add(before);
    this.set({ floor: agent, error: undefined });
    this.routeAudio();
    await this.routeMicrophone();
  }

  /** What the page can see of each call, for checking it in development. */
  debug() {
    return [...this.calls].map(([agent, call]) => ({
      agent,
      cid: call.cid,
      gain: this.gains.get(agent)?.gain.value,
      published: call.state.localParticipant?.publishedTracks,
      heard: (this.audio.get(agent) ?? []).map((a) => !a.muted),
    }));
  }

  async toggleMute(): Promise<void> {
    this.set({ muted: !this.state.muted });
    await this.routeMicrophone();
  }

  /** Leaves every call and ends the agents' sessions. */
  async leave(): Promise<void> {
    if (this.over) return;
    this.set({ phase: "ended", endedBy: "owner" });
    await this.hangUp(true);
  }

  private readonly onPageHide = (): void => {
    if (this.callId && !this.over)
      void fetch(`/api/calls/${this.callId}/end`, {
        method: "POST",
        keepalive: true,
        headers: { "x-desk-request": "1" },
      });
  };

  private follow(callId: string): void {
    const events = callEvents(callId);
    this.events = events;
    // The server sends everything said so far on each connection: start the list again.
    events.onopen = () => this.set({ lines: [] });
    events.onmessage = (message) => {
      const event = JSON.parse(message.data as string) as CallEvent;
      if (event.kind === "line")
        this.set({ lines: [...this.state.lines, event.line] });
      if (event.kind === "left") void this.drop(event.agent);
      if (event.kind === "ended" && !this.over) {
        this.set({ phase: "ended", endedBy: event.reason });
        void this.hangUp(false);
      }
    };
  }

  /** The owner's microphone, captured once for every call. */
  private async microphone() {
    if (!this.mic) {
      const input = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const ctx = new AudioContext();
      this.mic = { ctx, input, source: ctx.createMediaStreamSource(input) };
    }
    if (this.mic.ctx.state === "suspended") await this.mic.ctx.resume();
    return this.mic;
  }

  private async join(agent: AgentId, sessionId: string): Promise<void> {
    const client = await videoClient();
    const { ctx, source } = await this.microphone();
    // Silent until routeMicrophone opens it, so a newly joined agent never hears the owner
    // speak to someone else.
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const output = ctx.createMediaStreamDestination();
    source.connect(gain).connect(output);
    this.gains.get(agent)?.disconnect();
    this.gains.set(agent, gain);
    const call = client.call("agent", sessionId);
    this.calls.set(agent, call);
    await call.join();
    await call.publish(output.stream, SfuModels.TrackType.AUDIO);
    this.unwatch.set(agent, this.watch(agent, call));
    this.setAgent(agent, { state: "on" });
    this.routeAudio();
    await this.routeMicrophone();
  }

  /** An agent whose session ended on its own: leave its call; a tap brings it back. */
  private async drop(agent: AgentId): Promise<void> {
    const call = this.calls.get(agent);
    if (!call || this.over) return;
    this.calls.delete(agent);
    this.unwatch.get(agent)?.();
    this.unwatch.delete(agent);
    for (const element of this.audio.get(agent) ?? []) element.remove();
    this.audio.delete(agent);
    this.gains.get(agent)?.disconnect();
    this.gains.delete(agent);
    this.finishing.delete(agent);
    this.setAgent(agent, { state: "left", speaking: false });
    await call.leave().catch(() => undefined);
  }

  /** Plays the agent, and follows who is speaking on its call. */
  private watch(agent: AgentId, call: Call): () => void {
    const bound = new Set<string>();
    let seen = false;
    const subscription = call.state.participants$.subscribe((participants) => {
      let speaking = false;
      let remote = 0;
      for (const p of participants) {
        if (p.isLocalParticipant) {
          if (
            agent === this.state.floor &&
            p.isSpeaking !== this.state.ownerSpeaking
          )
            this.set({ ownerSpeaking: p.isSpeaking });
          continue;
        }
        remote += 1;
        speaking ||= p.isSpeaking;
        if (!bound.has(p.sessionId)) {
          bound.add(p.sessionId);
          const element = document.createElement("audio");
          element.autoplay = true;
          document.body.appendChild(element);
          this.audio.set(agent, [...(this.audio.get(agent) ?? []), element]);
          call.bindAudioElement(element, p.sessionId);
          this.routeAudio();
        }
      }
      if (remote > 0) seen = true;
      const line = this.state.agents[agent];
      if (seen && remote === 0 && line.state === "on" && !this.over) {
        // The agent left its call: the router ends a voice session that hears nobody.
        void this.drop(agent);
      } else if (line.speaking !== speaking) {
        this.setAgent(agent, { speaking });
        if (!speaking && this.finishing.delete(agent)) this.routeAudio();
      }
    });
    return () => subscription.unsubscribe();
  }

  /**
   * Only the agent with the floor is heard, and one that lost it mid-sentence until it
   * finishes. The others hear nothing, so all they could say is "are you still there?".
   */
  private routeAudio(): void {
    for (const [agent, elements] of this.audio) {
      const heard = agent === this.state.floor || this.finishing.has(agent);
      for (const element of elements) element.muted = !heard;
    }
  }

  /** The microphone goes to the agent with the floor and nobody else. */
  private async routeMicrophone(): Promise<void> {
    const { floor, muted } = this.state;
    const now = this.mic?.ctx.currentTime ?? 0;
    for (const [agent, gain] of this.gains) {
      // A short ramp, so switching who hears you makes no click.
      gain.gain.setTargetAtTime(agent === floor && !muted ? 1 : 0, now, 0.015);
    }
  }

  private async hangUp(tellServer: boolean): Promise<void> {
    window.removeEventListener("pagehide", this.onPageHide);
    this.events?.close();
    for (const stop of this.unwatch.values()) stop();
    this.unwatch.clear();
    await Promise.all(
      [...this.calls.values()].map((call) =>
        call.leave().catch(() => undefined),
      ),
    );
    this.calls.clear();
    for (const elements of this.audio.values())
      for (const element of elements) element.remove();
    this.audio.clear();
    this.gains.clear();
    if (this.mic) {
      for (const track of this.mic.input.getTracks()) track.stop();
      await this.mic.ctx.close().catch(() => undefined);
      this.mic = undefined;
    }
    this.set({
      ownerSpeaking: false,
      agents: Object.fromEntries(
        AGENTS.map((a) => [
          a.id,
          { ...this.state.agents[a.id], speaking: false },
        ]),
      ) as Record<AgentId, Line>,
    });
    if (tellServer && this.callId)
      await endCall(this.callId).catch(() => undefined);
  }
}

const nameOf = (agent: AgentId): string =>
  AGENTS.find((a) => a.id === agent)!.name;

function message(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError")
    return "the browser was not allowed to use the microphone.";
  return error instanceof Error ? error.message : String(error);
}

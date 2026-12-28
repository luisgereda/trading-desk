import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Bars, Picture, type Person } from "../stage/AgentStage";
import { AGENTS, AGENT_BY_ID, type AgentId } from "../stage/debate";
import type { Line, TeamCall, TeamCallState } from "./team-call";
import "./team-call.css";

const ENDED: Record<NonNullable<TeamCallState["endedBy"]>, string> = {
  owner: "You left the call.",
  idle: "The call ended after two quiet minutes.",
  limit: "The call reached its 30-minute limit.",
  error: "The call ended because of an error.",
};

/**
 * The call with the team about a verdict: everyone in their office, on camera. The desk
 * is there from the start; tap an analyst to bring them in and talk to them.
 */
export function TeamCallDialog({
  call,
  symbols,
  onClose,
}: {
  /** Started by whoever opened the dialog: a double mount must not start a second call. */
  call: TeamCall;
  symbols: readonly string[];
  onClose: () => void;
}) {
  const state = useSyncExternalStore(call.subscribe, call.getState);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => opener?.focus();
  }, []);

  const over = state.phase === "ended" || state.phase === "failed";
  const close = () => {
    void call.leave();
    onClose();
  };
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") close();
  };

  const onCall = AGENTS.filter((a) => state.agents[a.id].state === "on").map(
    (a) => a.id,
  );
  const speaker = AGENTS.find((a) => state.agents[a.id].speaking)?.id;
  const subject = symbols.join(", ");

  return createPortal(
    <div className="team-call" onKeyDown={onKey}>
      <div
        ref={dialog}
        className="call team-call__window"
        role="dialog"
        aria-modal="true"
        aria-label={`Team call${subject ? ` about ${subject}` : ""}`}
        tabIndex={-1}
      >
        <header className="call__bar">
          <span className="call__title">
            <i className="ri-vidicon-line call__icon" aria-hidden="true" />
            <span className="call__name">Team call</span>
            {subject ? <span className="call__subject">{subject}</span> : null}
          </span>
          <span className="call__tools">
            {over ? (
              <span className="call__ended">Ended</span>
            ) : (
              <span className="team-call__live">
                <span className="team-call__live-dot" aria-hidden="true" />
                <Timer from={state.startedAt} />
              </span>
            )}
            <span className="team-call__count">
              <i className="ri-group-line" aria-hidden="true" />
              {onCall.length + (over ? 0 : 1)} on the call
            </span>
          </span>
        </header>

        <div className="team-call__stage">
          <div className="call-grid team-call__grid">
            {AGENTS.map(({ id }) => (
              <AgentTile
                key={id}
                id={id}
                line={state.agents[id]}
                floor={
                  state.floor === id &&
                  !over &&
                  (state.agents[id].state === "on" ||
                    state.agents[id].state === "joining")
                }
                ownerSpeaking={state.ownerSpeaking && state.floor === id}
                muted={state.muted}
                over={over}
                others={onCall.filter((other) => other !== id)}
                speaker={speaker}
                onTalk={() => void call.talkTo(id)}
              />
            ))}
          </div>
          <Transcript lines={state.lines} />
        </div>

        <footer className="team-call__foot">
          <p className="team-call__status" aria-live="polite">
            {statusOf(state)}
          </p>
          <span className="team-call__controls">
            {over ? (
              <button type="button" className="call__btn" onClick={onClose}>
                Close
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="call__btn"
                  aria-pressed={state.muted}
                  onClick={() => void call.toggleMute()}
                >
                  <i
                    className={state.muted ? "ri-mic-off-line" : "ri-mic-line"}
                    aria-hidden="true"
                  />
                  {state.muted ? "Unmute" : "Mute"}
                </button>
                <button
                  type="button"
                  className="call__btn team-call__leave"
                  onClick={close}
                >
                  <i className="ri-phone-fill" aria-hidden="true" />
                  Leave
                </button>
              </>
            )}
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function statusOf(state: TeamCallState): string {
  if (state.phase === "failed")
    return `The call could not start: ${state.error}`;
  if (state.phase === "ended") return ENDED[state.endedBy ?? "owner"];
  if (state.error) return state.error;
  if (state.phase === "starting") return "Calling the desk…";
  const name = AGENT_BY_ID[state.floor].name;
  const line = state.agents[state.floor].state;
  if (line === "joining") return `Calling ${name}…`;
  // The agent who had the floor stepped out: nobody hears the owner now.
  if (line !== "on")
    return `${name} stepped out. Tap someone to bring them back.`;
  if (state.muted) return `Muted. Unmute to talk to ${name}.`;
  return `${name} hears you. Tap someone else to talk to them.`;
}

function AgentTile({
  id,
  line,
  floor,
  ownerSpeaking,
  muted,
  over,
  others,
  speaker,
  onTalk,
}: {
  id: AgentId;
  line: Line;
  floor: boolean;
  ownerSpeaking: boolean;
  muted: boolean;
  over: boolean;
  others: readonly AgentId[];
  speaker: AgentId | undefined;
  onTalk: () => void;
}) {
  const name = AGENT_BY_ID[id].name;
  const here = line.state === "on";
  const person: Person = {
    id,
    pose: line.speaking ? "talk" : here ? "idle" : "type",
    screen: here ? "call" : "work",
    speaking: line.speaking,
    ...(line.state === "joining" ? { state: "joining" as const } : {}),
  };
  const action = over
    ? undefined
    : here
      ? floor
        ? undefined
        : `Talk to ${name}`
      : line.state === "off" || line.state === "failed" || line.state === "left"
        ? `Bring in ${name}`
        : undefined;
  const classes = [
    "call-tile",
    "team-tile",
    `call-tile--${id}`,
    line.speaking ? "call-tile--speaking" : "",
    floor ? "team-tile--floor" : "",
    here ? "" : "team-tile--away",
  ]
    .filter(Boolean)
    .join(" ");

  const body = (
    <Picture person={person} others={others} speaker={speaker}>
      <span className="call-pill">
        <span
          className={`call-tile__dot call-tile__dot--${id}`}
          aria-hidden="true"
        />
        {name}
      </span>
      {line.speaking ? (
        <span className="call-pill call-pill--voice">
          <Bars on />
        </span>
      ) : null}
      {floor && here ? (
        <span className="team-tile__badge">
          <i
            className={muted ? "ri-mic-off-fill" : "ri-mic-fill"}
            aria-hidden="true"
          />
          {muted ? "Muted" : ownerSpeaking ? "Hearing you" : "Hears you"}
        </span>
      ) : null}
      {action && !here ? (
        <span className="team-tile__invite">
          <i className="ri-user-add-line" aria-hidden="true" />
          {/* The name is on the tile already; the button's label says it in full. */}
          {line.state === "failed"
            ? "Try again"
            : line.state === "left"
              ? "Bring back"
              : "Bring in"}
        </span>
      ) : null}
      {line.state === "left" ? (
        <span className="team-tile__note">Stepped out</span>
      ) : null}
    </Picture>
  );

  return action ? (
    <button
      type="button"
      className={classes}
      onClick={onTalk}
      aria-label={action}
    >
      {body}
    </button>
  ) : (
    <div className={classes}>{body}</div>
  );
}

function Transcript({ lines }: { lines: TeamCallState["lines"] }) {
  const list = useRef<HTMLUListElement>(null);
  // Follows new lines, unless the owner scrolled up to read an earlier one.
  const following = useRef(true);
  useEffect(() => {
    const element = list.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [lines.length]);
  // A resized window keeps the latest line in view too.
  const hasLines = lines.length > 0;
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (following.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasLines]);
  const onScroll = () => {
    const element = list.current;
    if (element)
      following.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  };
  return (
    <section className="team-call__notes" aria-label="Transcript">
      <h2 className="team-call__notes-title">Transcript</h2>
      {lines.length === 0 ? (
        <p className="team-call__empty">
          What is said on the call appears here.
        </p>
      ) : (
        <ul
          ref={list}
          className="team-call__lines"
          onScroll={onScroll}
          tabIndex={0}
          aria-live="polite"
        >
          {lines.map((line, i) => (
            <li key={i} className="team-call__line">
              <span
                className={
                  line.speaker === "owner"
                    ? "call-tile__dot team-call__dot--owner"
                    : `call-tile__dot call-tile__dot--${line.speaker}`
                }
                aria-hidden="true"
              />
              <span className="team-call__line-text">
                <b>
                  {line.speaker === "owner"
                    ? `You to ${AGENT_BY_ID[line.to ?? "desk"].name}`
                    : AGENT_BY_ID[line.speaker].name}
                </b>{" "}
                {line.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Timer({ from }: { from: number | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = from ? Math.max(0, Math.floor((now - from) / 1000)) : 0;
  return (
    <span className="viz-mono">
      {String(Math.floor(seconds / 60)).padStart(2, "0")}:
      {String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

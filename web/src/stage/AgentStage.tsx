import { useEffect, useRef, useState } from "react";
import {
  AGENTS,
  AGENT_BY_ID,
  gatherIndex,
  replayDurationMs,
  type AgentId,
  type Debate,
  type ReplayFrame,
} from "./debate";
import {
  AT_WORK,
  CANAL,
  LAPTOP,
  MUGS,
  OFFICES,
  OPENING_LINE,
  ROBOTS,
  ROLES,
  SIDE,
  boxStyle,
  laptopBox,
  mugBox,
  robotBox,
  screenStyle,
} from "./call";

/** How each analyst stands in this reply, from its hand-off calls. */
export type AnalystWork = {
  readonly running: number;
  readonly done: number;
  readonly failed: number;
  /** The latest progress text a running call sent, if any. */
  readonly detail: string | undefined;
};

export type StageMode =
  /** The desk is working: it has the analysts on a call, each at its own desk. */
  | { readonly kind: "live"; readonly writing: boolean }
  /** The discussion plays back as a call, one speaker at a time. */
  | {
      readonly kind: "replay";
      readonly debate: Debate;
      readonly frame: ReplayFrame;
      readonly onSkip: () => void;
    }
  /**
   * The discussion is over. A reply this page watched keeps its call on screen; an
   * older one shows only the transcript toggle.
   */
  | {
      readonly kind: "done";
      readonly debate: Debate | undefined;
      readonly startOpen: boolean;
      /** Plays the discussion again; absent while there is nothing to replay. */
      readonly onReplay?: (() => void) | undefined;
    };

type Work = Readonly<Partial<Record<AgentId, AnalystWork>>>;

/** What a robot does on camera: rows of its sheet (see call.ts). */
export type Pose = "idle" | "talk" | "type" | "thumbs" | "cheer";
/** What its laptop shows: its own work, the call (the others' faces), or a mark. */
export type Screen = "work" | "call" | "done" | "failed" | "verdict";

export type Person = {
  readonly id: AgentId;
  readonly pose: Pose;
  readonly screen: Screen;
  readonly speaking: boolean;
  readonly state?: "joining" | "done" | "failed";
};

type Notes = {
  readonly subject: string;
  readonly lines: Debate["lines"];
  readonly verdict: string | undefined;
};

type View =
  | { readonly kind: "title" }
  | { readonly kind: "closeup"; readonly person: Person; readonly text: string }
  | {
      readonly kind: "grid";
      readonly people: readonly Person[];
      readonly notes?: Notes;
    };

type Caption =
  | {
      readonly kind: "line";
      readonly speaker: AgentId;
      readonly text: string;
      readonly chars: number;
    }
  /** The next speaker is about to start. */
  | { readonly kind: "waiting" }
  | { readonly kind: "status"; readonly text: string };

type Scene = {
  readonly key: string;
  readonly view: View;
  readonly caption: Caption;
};

const REDUCED_MOTION =
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/*
 * While the analysts work, like the morning call ChatGPT drew: a title card; the desk
 * gets everyone on video while the analysts join; then, for each working analyst, a
 * one-to-one call with the desk where it says what it is doing, and a close-up of it
 * at its own desk. The desk working alone goes between its desk and the call. Timings
 * in beats of one second, counted from the start of the current phase.
 */
const TITLE_BEATS = 2;
const OPENING_BEATS = 3;
const JOINING_BEATS = 2;
const TURN_BEATS = 4;

function liveScene(
  work: Work,
  beat: number,
  since: number,
  status: string,
): Scene {
  const analysts = AGENTS.filter((a) => a.id !== "desk" && work[a.id]).map(
    (a) => a.id,
  );
  const running = analysts.filter((id) => work[id]!.running > 0);
  // The call always opens on the title card; a phase that began under it starts after it.
  if (beat < TITLE_BEATS)
    return {
      key: "title",
      view: { kind: "title" },
      caption: { kind: "status", text: status },
    };
  const rel = Math.max(0, beat - Math.max(since, TITLE_BEATS));

  const onCall = (id: AgentId, speaking: boolean): Person => {
    const state = work[id];
    const pose: Pose = speaking
      ? "talk"
      : id === "desk" || state?.running
        ? "idle"
        : "thumbs";
    const mark =
      id === "desk" || state?.running
        ? undefined
        : state && state.done > 0
          ? "done"
          : "failed";
    return {
      id,
      pose,
      screen: "call",
      speaking,
      ...(mark ? { state: mark } : {}),
    };
  };
  const atDesk = (id: AgentId): Person => ({
    id,
    pose: "type",
    screen: "work",
    speaking: false,
  });
  const call = (ids: readonly AgentId[], speaker: AgentId): View => ({
    kind: "grid",
    people: ids.map((id) => onCall(id, id === speaker)),
  });

  if (running.length > 0) {
    if (rel < OPENING_BEATS) {
      const people = (["desk", ...running] as AgentId[]).map((id) =>
        id !== "desk" && rel < JOINING_BEATS
          ? { ...onCall(id, false), state: "joining" as const }
          : onCall(id, id === "desk"),
      );
      return {
        key: "group",
        view: { kind: "grid", people },
        caption: {
          kind: "line",
          speaker: "desk",
          text: OPENING_LINE,
          chars: OPENING_LINE.length,
        },
      };
    }
    // Each working analyst in turn: on a call with the desk, then at its own desk.
    const turn = Math.floor((rel - OPENING_BEATS) / TURN_BEATS);
    const cycle = Math.floor(turn / (2 * running.length));
    const id = running[Math.floor(turn / 2) % running.length]!;
    const text = work[id]?.detail ?? AT_WORK[id][cycle % AT_WORK[id].length]!;
    if (turn % 2 === 0) {
      return {
        key: `duo-${id}`,
        view: call(["desk", id], id),
        caption: { kind: "line", speaker: id, text, chars: text.length },
      };
    }
    return {
      key: `close-${id}`,
      view: { kind: "closeup", person: atDesk(id), text },
      caption: { kind: "status", text: status },
    };
  }

  // The desk alone: at its desk, then on the call with the analysts who are back.
  const turn = Math.floor(rel / TURN_BEATS);
  const text = AT_WORK.desk[Math.floor(turn / 2) % AT_WORK.desk.length]!;
  if (turn % 2 === 0 || analysts.length === 0) {
    return {
      key: "close-desk",
      view: { kind: "closeup", person: atDesk("desk"), text },
      caption: { kind: "status", text: status },
    };
  }
  return {
    key: "group",
    view: call(["desk", ...analysts], "desk"),
    caption: { kind: "line", speaker: "desk", text, chars: text.length },
  };
}

/** Everyone on the decision call: the desk, and each analyst that worked or speaks. */
function participants(debate: Debate, work: Work): AgentId[] {
  const speaks = new Set(debate.lines.map((line) => line.speaker));
  return AGENTS.filter(
    (a) => a.id === "desk" || work[a.id] || speaks.has(a.id),
  ).map((a) => a.id);
}

/** The verdict card's text: the first sentence of the desk's last line. */
function verdictOf(text: string): string {
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  return sentence.length > 90 ? `${sentence.slice(0, 89)}…` : sentence;
}

function replayScene(debate: Debate, frame: ReplayFrame, work: Work): Scene {
  const verdictAt = gatherIndex(debate);
  const line = debate.lines[frame.index];
  const speaker = line && !frame.entering ? line.speaker : undefined;
  const typed =
    line !== undefined && !frame.entering && frame.chars >= line.text.length;
  const upTo = frame.index + (typed ? 1 : 0);
  const verdictLine = debate.lines[verdictAt];
  const verdict =
    verdictLine && upTo > verdictAt ? verdictOf(verdictLine.text) : undefined;
  const people = participants(debate, work).map((id): Person => ({
    id,
    pose: id === speaker ? "talk" : verdict ? "thumbs" : "idle",
    screen: verdict ? "verdict" : "call",
    speaking: id === speaker,
  }));
  const notes = {
    subject: debate.subject,
    lines: debate.lines.slice(0, Math.min(upTo, verdictAt)),
    verdict,
  };
  const caption: Caption =
    line && speaker
      ? { kind: "line", speaker, text: line.text, chars: frame.chars }
      : { kind: "waiting" };
  return { key: "group", view: { kind: "grid", people, notes }, caption };
}

function doneScene(debate: Debate | undefined, work: Work): Scene {
  const ids = debate
    ? participants(debate, work)
    : (AGENTS.filter((a) => a.id === "desk" || work[a.id]).map(
        (a) => a.id,
      ) as AgentId[]);
  const verdictLine = debate?.lines[gatherIndex(debate)];
  const people = ids.map((id): Person => ({
    id,
    pose: "cheer",
    screen: "verdict",
    speaking: false,
  }));
  const notes = debate
    ? {
        subject: debate.subject,
        lines: debate.lines,
        verdict: verdictLine ? verdictOf(verdictLine.text) : undefined,
      }
    : undefined;
  return {
    key: "group",
    view: { kind: "grid", people, notes },
    caption: { kind: "status", text: "Call ended. The verdict is below." },
  };
}

/** Whole seconds since `active` became true; 0 while it is false. */
function useBeat(active: boolean): number {
  const [start, setStart] = useState<number | undefined>(undefined);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    const at = performance.now();
    setStart(at);
    setNow(at);
    const timer = window.setInterval(() => setNow(performance.now()), 500);
    return () => window.clearInterval(timer);
  }, [active]);
  return active && start !== undefined ? Math.floor((now - start) / 1000) : 0;
}

export function AgentStage({ work, mode }: { work: Work; mode: StageMode }) {
  const beat = useBeat(mode.kind === "live");
  const seconds = useBeat(mode.kind !== "done");
  const status = statusLine(work, mode.kind === "live" && mode.writing);

  // The beat the current live phase began: analysts on the call, or the desk alone.
  const anyRunning = AGENTS.some((a) => a.id !== "desk" && work[a.id]?.running);
  const phase = useRef({ calling: false, since: 0, started: false });
  if (
    mode.kind === "live" &&
    (!phase.current.started || anyRunning !== phase.current.calling)
  ) {
    phase.current = {
      calling: anyRunning,
      since: phase.current.started ? beat : 0,
      started: true,
    };
  }

  const scene =
    mode.kind === "live"
      ? liveScene(work, beat, phase.current.since, status)
      : mode.kind === "replay"
        ? replayScene(mode.debate, mode.frame, work)
        : doneScene(mode.debate, work);
  const debate = mode.kind === "live" ? undefined : mode.debate;
  const people =
    scene.view.kind === "grid"
      ? scene.view.people.length
      : 1 + AGENTS.filter((a) => a.id !== "desk" && work[a.id]?.running).length;
  const voice = scene.view.kind === "grid" && people === 2;

  if (mode.kind === "done") {
    return (
      <section
        className="call-stage"
        aria-label="The desk's call with its analysts"
      >
        <DoneCall
          debate={mode.debate}
          work={work}
          celebrate={mode.startOpen}
          onReplay={mode.onReplay}
        />
      </section>
    );
  }

  return (
    <section
      className="call-stage"
      aria-label="The desk's call with its analysts"
    >
      <div className={`call call--${mode.kind}`}>
        <header className="call__bar">
          <span className="call__title">
            <i className="ri-vidicon-line call__icon" aria-hidden="true" />
            <span className="call__name">
              {mode.kind === "live" ? "Research call" : "Decision call"}
            </span>
            {debate?.subject ? (
              <span className="call__subject">{debate.subject}</span>
            ) : null}
            {mode.kind === "live" ? (
              <span className="call__subject" aria-live="polite">
                {progress(work)}
              </span>
            ) : null}
          </span>
          <span className="call__meta">
            <span className="call__people">
              <i
                className={voice ? "ri-phone-fill" : "ri-vidicon-fill"}
                aria-hidden="true"
              />
              {voice ? "Voice call" : `${people} on the call`}
            </span>
            <span className="call__timer">
              <span className="call__rec" aria-hidden="true" />
              {clock(seconds)}
            </span>
            {mode.kind === "replay" ? (
              <button type="button" className="call__btn" onClick={mode.onSkip}>
                Skip
                <i className="ri-skip-forward-line" aria-hidden="true" />
              </button>
            ) : null}
          </span>
        </header>
        <div className="call__view">
          <Crossfade viewKey={scene.key}>
            <ViewOf view={scene.view} />
          </Crossfade>
        </div>
        <CaptionOf caption={scene.caption} announce={mode.kind === "replay"} />
      </div>
      {mode.kind === "replay" ? (
        <Lines
          debate={mode.debate}
          upTo={linesShown(mode.debate, mode.frame)}
        />
      ) : null}
    </section>
  );
}

/**
 * The call once it ended: everyone on one row at their desk, the way they left it,
 * with the replay, the whole last view of the call, and the transcript a click away.
 */
function DoneCall({
  debate,
  work,
  celebrate,
  onReplay,
}: {
  debate: Debate | undefined;
  work: Work;
  /** The page watched this call: the team cheers once. */
  celebrate: boolean;
  onReplay: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const [transcript, setTranscript] = useState(false);
  const scene = doneScene(debate, work);
  const people = scene.view.kind === "grid" ? scene.view.people : [];
  const length = debate
    ? clock(Math.round(replayDurationMs(debate) / 1000))
    : undefined;

  const replay = (event: React.MouseEvent<HTMLButtonElement>) => {
    const stage = event.currentTarget.closest(".call-stage");
    onReplay?.();
    // The call starts over at the top of the reply: bring it into view.
    requestAnimationFrame(() =>
      stage?.scrollIntoView({
        block: "nearest",
        behavior: REDUCED_MOTION ? "auto" : "smooth",
      }),
    );
  };

  return (
    <>
      <div className="call call--done">
        <header className="call__bar">
          <span className="call__title">
            <i className="ri-vidicon-line call__icon" aria-hidden="true" />
            <span className="call__name">Decision call</span>
            <span className="call__ended">Ended</span>
            {debate?.subject ? (
              <span className="call__subject">{debate.subject}</span>
            ) : null}
          </span>
          <span className="call__tools">
            {onReplay ? (
              <button type="button" className="call__btn" onClick={replay}>
                <i className="ri-reset-left-line" aria-hidden="true" />
                Replay
              </button>
            ) : null}
            <button
              type="button"
              className="call__icon-btn"
              aria-pressed={expanded}
              aria-label={
                expanded ? "Show everyone on one row" : "Show the whole call"
              }
              title={
                expanded ? "Show everyone on one row" : "Show the whole call"
              }
              onClick={() => setExpanded((value) => !value)}
            >
              <i
                className={
                  expanded
                    ? "ri-collapse-diagonal-line"
                    : "ri-expand-diagonal-line"
                }
                aria-hidden="true"
              />
            </button>
          </span>
        </header>
        <div className="call__stage">
          {expanded ? (
            <div className="call__view">
              <ViewOf view={scene.view} />
            </div>
          ) : (
            <div
              className="call-strip"
              style={{ "--n": people.length } as React.CSSProperties}
            >
              {people.map((person) => (
                <div
                  key={person.id}
                  className={`call-thumb call-thumb--${SIDE[person.id]}`}
                >
                  <div className="call-thumb__frame">
                    <Picture person={person} others={[]} />
                  </div>
                  <span className="call-thumb__name">
                    {AGENT_BY_ID[person.id].name}
                  </span>
                </div>
              ))}
            </div>
          )}
          {celebrate ? <Celebration /> : null}
        </div>
        <footer className="call__foot">
          {debate ? (
            <button
              type="button"
              className="call__transcript"
              aria-expanded={transcript}
              onClick={() => setTranscript((value) => !value)}
            >
              <i className="ri-file-list-3-line" aria-hidden="true" />
              Transcript
              <i
                className="ri-arrow-down-s-line call__chevron"
                aria-hidden="true"
              />
            </button>
          ) : (
            <span />
          )}
          <span className="call__stats">
            {people.length} agents
            {length ? (
              <>
                <span aria-hidden="true">·</span>
                <span title="Length of the replay">
                  <i className="ri-time-line" aria-hidden="true" /> {length}
                </span>
              </>
            ) : null}
          </span>
        </footer>
      </div>
      {transcript && debate ? (
        <Lines debate={debate} upTo={debate.lines.length} />
      ) : null}
    </>
  );
}

function linesShown(debate: Debate, frame: ReplayFrame): number {
  const line = debate.lines[frame.index];
  return (
    frame.index +
    (line && !frame.entering && frame.chars >= line.text.length ? 1 : 0)
  );
}

/**
 * A cut between two views of the call is a crossfade (choreograph: swapping views in
 * one container): the old view stays on top of the new one and fades out while the
 * new one fades in, so there is never an empty frame between them.
 */
const CROSSFADE_MS = 280;

function Crossfade({
  viewKey,
  children,
}: {
  viewKey: string;
  children: React.ReactNode;
}) {
  const shown = useRef({ key: viewKey, node: children });
  const [leaving, setLeaving] = useState<
    { key: string; node: React.ReactNode } | undefined
  >(undefined);
  if (shown.current.key !== viewKey) {
    const old = shown.current;
    shown.current = { key: viewKey, node: children };
    if (!REDUCED_MOTION) setLeaving(old);
  } else {
    shown.current.node = children;
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(undefined), CROSSFADE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  return (
    <>
      <div key={viewKey} className="call-layer">
        {children}
      </div>
      {leaving && leaving.key !== viewKey ? (
        <div
          key={leaving.key}
          className="call-layer call-layer--out"
          aria-hidden="true"
        >
          {leaving.node}
        </div>
      ) : null}
    </>
  );
}

function ViewOf({ view }: { view: View }) {
  if (view.kind === "title") {
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return (
      <div className="call-title">
        <img src={CANAL} alt="" draggable={false} />
        <div className="call-title__text">
          <span className="call-title__meta">Stream desk · {time}</span>
          <span className="call-title__name">The research call</span>
          <span className="call-title__rule" />
          <span className="call-title__sub">Calling the analysts…</span>
        </div>
      </div>
    );
  }
  if (view.kind === "closeup") {
    const { person } = view;
    return (
      <div className="call-closeup">
        <Picture person={person} others={[]}>
          <span
            className={`call-tag call-tag--${person.id} call-tag--${SIDE[person.id]}`}
          >
            {AGENT_BY_ID[person.id].name}
          </span>
          <span className={`call-card call-card--${SIDE[person.id]}`}>
            <span className="call-card__label">
              <span className="call-card__dot" />
              At their desk
            </span>
            <span className="call-card__text">{view.text}</span>
          </span>
        </Picture>
      </div>
    );
  }
  const cells = view.people.length + (view.notes ? 1 : 0);
  const [cols, rows] = cells <= 3 ? [cells, 1] : cells === 4 ? [2, 2] : [3, 2];
  // Two people talking get big cameras with their names under them, like a one-to-one call.
  const duo = view.people.length === 2 && !view.notes;
  const ids = view.people.map((person) => person.id);
  const speaker = view.people.find((person) => person.speaking)?.id;
  return (
    <div
      className={duo ? "call-grid call-grid--duo" : "call-grid"}
      style={{ "--cols": cols, "--rows": rows } as React.CSSProperties}
    >
      {view.people.map((person) => (
        <Tile
          key={person.id}
          person={person}
          others={ids.filter((id) => id !== person.id)}
          speaker={speaker}
          duo={duo}
        />
      ))}
      {view.notes ? <NotesCell notes={view.notes} /> : null}
    </div>
  );
}

/** One camera: the agent's office, the robot at its desk, its mug and laptop. */
export function Picture({
  person,
  others,
  speaker,
  children,
}: {
  person: Person;
  /** The others on the call, whose faces its laptop shows. */
  others: readonly AgentId[];
  speaker?: AgentId | undefined;
  children?: React.ReactNode;
}) {
  const { id } = person;
  const mirrored = SIDE[id] === "right";
  return (
    <div className="call-picture">
      <img
        className="call-picture__office"
        src={OFFICES[id]}
        alt=""
        draggable={false}
      />
      <img
        className={
          mirrored
            ? "call-picture__prop call-picture__prop--mirrored"
            : "call-picture__prop"
        }
        src={LAPTOP}
        style={boxStyle(laptopBox(id))}
        alt=""
        draggable={false}
      />
      <div
        className={`call-screen call-screen--${person.screen}`}
        style={screenStyle(id)}
        aria-hidden="true"
      >
        <ScreenOf
          id={id}
          screen={person.screen}
          others={others}
          speaker={speaker}
        />
      </div>
      <div
        className={`call-robot call-robot--${person.pose} call-robot--${id}`}
        style={boxStyle(robotBox(id))}
      >
        <img
          className="call-robot__sheet"
          src={ROBOTS[id]}
          alt=""
          draggable={false}
        />
      </div>
      <img
        className="call-picture__prop"
        src={MUGS[id]}
        style={boxStyle(mugBox(id))}
        alt=""
        draggable={false}
      />
      {person.state === "joining" ? (
        <span className="call-joining">
          <i className="ri-vidicon-fill" aria-hidden="true" />
          Joining…
        </span>
      ) : null}
      {children}
    </div>
  );
}

/** A robot's face, from the first frame of its sheet; the speaker's moves its mouth. */
function Face({ id, talking }: { id: AgentId; talking: boolean }) {
  return (
    <span className={talking ? "call-face call-face--talking" : "call-face"}>
      <img src={ROBOTS[id]} alt="" draggable={false} />
    </span>
  );
}

function ScreenOf({
  id,
  screen,
  others,
  speaker,
}: {
  id: AgentId;
  screen: Screen;
  others: readonly AgentId[];
  speaker: AgentId | undefined;
}) {
  if (screen === "work") {
    return (
      <>
        <span className={`call-screen__label call-screen__label--${id}`}>
          {AGENT_BY_ID[id].name}
        </span>
        <span className="call-screen__bars">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <span
              key={i}
              className={`call-screen__bar call-screen__bar--${id}`}
            />
          ))}
        </span>
      </>
    );
  }
  if (screen === "call" && others.length === 1) {
    // A one-to-one call: the other's face, name and voice, and the red hang-up button.
    const other = others[0]!;
    return (
      <span className="call-screen__one">
        <Face id={other} talking={speaker === other} />
        <span className="call-screen__who">{AGENT_BY_ID[other].name}</span>
        <span className="call-screen__wave">
          <Bars on={speaker === other} />
        </span>
        <span className="call-screen__hangup">
          <i className="ri-phone-fill" />
        </span>
      </span>
    );
  }
  if (screen === "call") {
    return (
      <span className="call-screen__group">
        <span
          className={
            others.length > 1
              ? "call-screen__faces"
              : "call-screen__faces call-screen__faces--one"
          }
        >
          {others.slice(0, 4).map((other) => (
            <span
              key={other}
              className={
                other === speaker
                  ? `call-screen__cell call-screen__cell--${other} call-screen__cell--speaking`
                  : `call-screen__cell call-screen__cell--${other}`
              }
            >
              <Face id={other} talking={other === speaker} />
            </span>
          ))}
        </span>
        <span className="call-screen__controls">
          <i className="ri-mic-fill" />
          <span className="call-screen__hangup">
            <i className="ri-phone-fill" />
          </span>
          <i className="ri-vidicon-fill" />
        </span>
      </span>
    );
  }
  const ok = screen !== "failed";
  return (
    <span
      className={
        ok ? "call-screen__mark" : "call-screen__mark call-screen__mark--failed"
      }
    >
      <i className={ok ? "ri-check-line" : "ri-close-line"} />
      {screen === "verdict" ? "Verdict" : ok ? "Report in" : "No answer"}
    </span>
  );
}

function Tile({
  person,
  others,
  speaker,
  duo,
}: {
  person: Person;
  others: readonly AgentId[];
  /** Who is talking on the call, if anyone: the others' laptops show them talking. */
  speaker: AgentId | undefined;
  duo: boolean;
}) {
  const { id } = person;
  return (
    <div
      className={`call-tile call-tile--${id}${person.speaking ? " call-tile--speaking" : ""}`}
    >
      <Picture person={person} others={others} speaker={speaker}>
        {duo ? null : (
          <span className="call-pill">
            <span
              className={`call-tile__dot call-tile__dot--${id}`}
              aria-hidden="true"
            />
            {AGENT_BY_ID[id].name}
            {person.state === "done" ? (
              <i
                className="ri-check-line call-tile__ok"
                aria-label="Report in"
              />
            ) : null}
            {person.state === "failed" ? (
              <i
                className="ri-close-line call-tile__failed"
                aria-label="No answer"
              />
            ) : null}
          </span>
        )}
        {person.speaking && !duo ? (
          <span className="call-pill call-pill--voice">
            <Bars on />
          </span>
        ) : null}
      </Picture>
      {duo ? (
        <div className="call-tile__name">
          <span
            className={`call-tile__dot call-tile__dot--${id}`}
            aria-hidden="true"
          />
          <span className="call-tile__who">{AGENT_BY_ID[id].name}</span>
          <span className="call-tile__role">{ROLES[id]}</span>
          <span className="call-tile__state">
            {person.speaking ? (
              <Bars on />
            ) : (
              <i className="ri-more-fill call-tile__more" aria-hidden="true" />
            )}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function NotesCell({ notes }: { notes: Notes }) {
  return (
    <div
      className={
        notes.verdict ? "call-notes call-notes--verdict" : "call-notes"
      }
    >
      <span className="call-notes__label">{notes.subject || "Notes"}</span>
      <span className="call-notes__title">
        {notes.verdict ? "Verdict" : "Shared notes"}
      </span>
      {notes.verdict ? (
        <p className="call-notes__verdict">{notes.verdict}</p>
      ) : (
        <ul className="call-notes__list">
          {notes.lines.slice(-3).map((line, i) => (
            <li key={`${notes.lines.length}-${i}`} className="call-notes__item">
              <span
                className={`call-tile__dot call-tile__dot--${line.speaker}`}
                aria-hidden="true"
              />
              <span className="call-notes__text">
                <b>{AGENT_BY_ID[line.speaker].name}</b> {line.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CaptionOf({
  caption,
  announce,
}: {
  caption: Caption;
  announce: boolean;
}) {
  if (caption.kind === "status") {
    return (
      <div className="call__caption">
        <p className="call__status">{caption.text}</p>
      </div>
    );
  }
  if (caption.kind === "waiting") {
    return (
      <div className="call__caption">
        <Bars on />
      </div>
    );
  }
  const { speaker, text, chars } = caption;
  return (
    <div className="call__caption">
      <span className={`call__speaker call__speaker--${speaker}`}>
        <Bars on={chars < text.length || !announce} />
        {AGENT_BY_ID[speaker].name}
      </span>
      <p className="call__line" aria-hidden="true">
        {text.slice(0, chars)}
      </p>
      {/* Screen readers hear each line of the discussion once, whole, not letter by
          letter; the live phase is announced by the progress in the bar instead. */}
      {announce ? (
        <p className="office-sr" aria-live="polite">
          {AGENT_BY_ID[speaker].name}: {text}
        </p>
      ) : null}
    </div>
  );
}

export function Bars({ on }: { on: boolean }) {
  return (
    <span
      className={on ? "call-bars call-bars--on" : "call-bars"}
      aria-hidden="true"
    >
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

/** A banner and a burst of confetti in the team's colors, once. */
const CONFETTI_COLORS = [
  "#005fff",
  "#6b3fd4",
  "#0b6e80",
  "#006643",
  "#b3093c",
  "#f5b700",
];
const CONFETTI = Array.from({ length: 36 }, (_, i) => ({
  left: (i * 37 + 11) % 100,
  delay: (i * 53) % 700,
  duration: 1500 + ((i * 97) % 900),
  color: CONFETTI_COLORS[i % CONFETTI_COLORS.length]!,
  turn: (i % 2 ? 1 : -1) * (360 + ((i * 61) % 360)),
}));

function Celebration() {
  return (
    <div className="call-party" aria-hidden="true">
      <span className="call-party__banner">
        <i className="ri-notification-3-fill" />
        Verdict ready
      </span>
      {CONFETTI.map((piece, i) => (
        <span
          key={i}
          className="call-party__piece"
          style={
            {
              left: `${piece.left}%`,
              background: piece.color,
              animationDelay: `${piece.delay}ms`,
              animationDuration: `${piece.duration}ms`,
              "--turn": `${piece.turn}deg`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

function clock(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** How many of the analysts' reports are back. */
function progress(work: Work): string {
  const ids = (Object.keys(work) as AgentId[]).filter((id) => work[id]);
  const total = ids.reduce(
    (sum, id) => sum + work[id]!.running + work[id]!.done + work[id]!.failed,
    0,
  );
  const back = ids.reduce(
    (sum, id) => sum + work[id]!.done + work[id]!.failed,
    0,
  );
  return total > 0 ? `${back} of ${total} reports in` : "";
}

function statusLine(work: Work, writing: boolean): string {
  const ids = (Object.keys(work) as AgentId[]).filter((id) => work[id]);
  const running = ids.filter((id) => work[id]!.running > 0);
  if (running.length === 1) {
    const id = running[0]!;
    return `${AGENT_BY_ID[id].name} is at their desk: ${work[id]!.detail ?? AGENT_BY_ID[id].working}`;
  }
  if (running.length > 1)
    return `The desk has ${listNames(running)} on the call.`;
  if (writing || ids.length > 0) return "The desk is weighing what they said…";
  return "The desk is working…";
}

/** The discussion as chat messages, one per line said so far. */
function Lines({ debate, upTo }: { debate: Debate; upTo: number }) {
  if (upTo <= 0) return null;
  return (
    <ol
      className="desk-lines"
      aria-label={
        debate.subject ? `Discussion of ${debate.subject}` : "Discussion"
      }
    >
      {debate.lines.slice(0, upTo).map((line, i) => (
        <li key={i} className={`desk-line desk-line--${line.speaker}`}>
          <span
            className={`desk-line__face desk-line__face--${line.speaker}`}
            aria-hidden="true"
          >
            <img src={ROBOTS[line.speaker]} alt="" draggable={false} />
          </span>
          <span className="desk-line__body">
            <span className="desk-line__name">
              {AGENT_BY_ID[line.speaker].name}
            </span>
            <span className="desk-line__text">{line.text}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function listNames(ids: readonly AgentId[]): string {
  const names = ids.map((id) => AGENT_BY_ID[id].name);
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

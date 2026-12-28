import { useEffect, useMemo, useState } from "react";
import {
  AssistantMessageItem,
  type AssistantMessageParams,
} from "@stream-io/stream-agents-react";
import { AgentAvatar } from "../AgentAvatar";
import { mentionOf } from "../mentions";
import { ReplyTextContext } from "../reply-text";
import { AgentStage, type AnalystWork, type StageMode } from "./AgentStage";
import {
  agentOfTool,
  frameAt,
  hasDebateStart,
  parseDebate,
  replayDurationMs,
  AGENT_BY_ID,
  type AgentId,
} from "./debate";

/*
 * Kept for the page's lifetime, outside React, so a reply scrolled away and back
 * neither replays nor forgets where it was.
 */
/** Replies this page watched being written: only those play their discussion. */
const WATCHED = new Set<string>();
/** When each reply's replay began (performance.now()); a skipped one is also in SKIPPED. */
const REPLAY_STARTED = new Map<string, number>();
const SKIPPED = new Set<string>();
/** How many times the owner asked to see a reply's discussion again. */
const REPLAYS = new Map<string, number>();

const REDUCED_MOTION =
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * A desk reply with its analysts' table above it. A reply that used no analyst and
 * wrote no discussion renders exactly as the SDK draws it.
 */
/** The reply's whole text reaches the blocks inside it, such as the Buy/Sell block. */
export function DeskReply(props: AssistantMessageParams) {
  return (
    <ReplyTextContext.Provider value={props.text || props.message.text}>
      <DeskReplyBody {...props} />
    </ReplyTextContext.Provider>
  );
}

function DeskReplyBody(props: AssistantMessageParams) {
  const { message, parts, text, isGenerating } = props;
  const key = message.responseId ?? message.id;
  if (isGenerating) WATCHED.add(key);
  const watched = WATCHED.has(key);

  const fullText = text || message.text;
  const debate = useMemo(() => parseDebate(fullText), [fullText]);
  const debateStarted = hasDebateStart(fullText);

  const work = useMemo(() => {
    const byAgent: Partial<Record<AgentId, AnalystWork>> = {};
    for (const part of parts) {
      if (part.type !== "tool") continue;
      const id = agentOfTool(part.call.name);
      if (!id) continue;
      const prev = byAgent[id] ?? {
        running: 0,
        done: 0,
        failed: 0,
        detail: undefined,
      };
      const status = part.call.status;
      const running =
        status === "running" ||
        status === "awaiting_approval" ||
        status === "awaiting_authorization";
      byAgent[id] = {
        running: prev.running + (running ? 1 : 0),
        done: prev.done + (status === "completed" ? 1 : 0),
        failed:
          prev.failed + (status === "failed" || status === "cancelled" ? 1 : 0),
        detail: running && part.call.detail ? part.call.detail : prev.detail,
      };
    }
    return byAgent;
  }, [parts]);

  const replay = useReplay(key, debate, watched);
  const replays = REPLAYS.get(key) ?? 0;
  // Hold the verdict back while the discussion is first written and played. A block
  // that never closes or holds no lines releases the text once the reply ends. A
  // replay the owner asks for never hides the verdict again.
  const holding =
    watched &&
    debateStarted &&
    replays === 0 &&
    (debate ? !replay.done : isGenerating);

  const shownParts = useMemo(() => {
    const out = parts.filter(
      (part) => part.type !== "tool" || !agentOfTool(part.call.name),
    );
    if (!holding) return out;
    const cut = out.findIndex(
      (part) => part.type === "text" && hasDebateStart(part.text),
    );
    // Tool calls stay: an order card must never wait behind the animation.
    return cut < 0
      ? out
      : out.filter((part, i) => i < cut || part.type === "tool");
  }, [parts, holding]);

  useScrollToAnswer(key, watched && !isGenerating && !holding);

  // A question that started with "@News" (say) went to that analyst through the
  // desk: its answer is signed with the analyst's name, without the call.
  const addressed = addressedTo(props.state, message.id);
  if (addressed && addressed !== "desk") {
    const working = isGenerating && !text.trim();
    return (
      <Signed
        id={addressed}
        createdAt={message.createdAt}
        status={
          working
            ? (work[addressed]?.detail ??
              `${AGENT_BY_ID[addressed].name} is looking into it…`)
            : undefined
        }
      >
        <AssistantMessageItem
          {...props}
          parts={parts.filter(
            (part) => part.type !== "tool" || !agentOfTool(part.call.name),
          )}
        />
      </Signed>
    );
  }

  const usesTable = Object.keys(work).length > 0 || debate !== undefined;
  if (!usesTable) {
    return (
      <Signed createdAt={message.createdAt}>
        <AssistantMessageItem {...props} />
      </Signed>
    );
  }

  let mode: StageMode;
  if (debate && !replay.done) {
    mode = {
      kind: "replay",
      debate,
      frame: replay.frame!,
      onSkip: replay.skip,
    };
  } else if (isGenerating && !debate) {
    mode = { kind: "live", writing: debateStarted };
  } else {
    // Under reduced motion there is nothing to replay: the transcript is the discussion.
    const onReplay =
      debate && !isGenerating && !REDUCED_MOTION ? replay.again : undefined;
    mode = {
      kind: "done",
      debate,
      startOpen: watched || replays > 0,
      onReplay,
    };
  }

  return (
    <div className="desk-reply">
      {/* A new key per replay: the room starts over, everyone back at their desks. */}
      <AgentStage key={replays} work={work} mode={mode} />
      <Signed createdAt={message.createdAt}>
        <AssistantMessageItem
          {...props}
          parts={shownParts}
          text={holding ? "" : text}
        />
      </Signed>
    </div>
  );
}

const timeOfDay = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
});
const dayAndTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** The agent the question this reply answers was addressed to, from its "@Name". */
function addressedTo(
  state: AssistantMessageParams["state"],
  replyId: string,
): AgentId | undefined {
  const messages = state?.state.getLatestValue().messages ?? [];
  const at = messages.findIndex((message) => message.id === replyId);
  for (let i = (at < 0 ? messages.length : at) - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user") return mentionOf(message.text);
  }
  return undefined;
}

/** A reply under its agent's face, name and the time it was written. */
function Signed({
  id = "desk",
  createdAt,
  status,
  children,
}: {
  id?: AgentId;
  createdAt: Date | undefined;
  /** What the agent is doing while nothing of the reply shows yet. */
  status?: string | undefined;
  children: React.ReactNode;
}) {
  const today =
    createdAt && createdAt.toDateString() === new Date().toDateString();
  return (
    <div className="desk-msg">
      <AgentAvatar id={id} size={32} />
      <div className="desk-msg__body">
        <div className="desk-msg__head">
          <span className="desk-msg__name">{AGENT_BY_ID[id].name}</span>
          {id !== "desk" ? (
            <span className="desk-msg__via">via the desk</span>
          ) : null}
          {createdAt ? (
            <time dateTime={createdAt.toISOString()}>
              {(today ? timeOfDay : dayAndTime).format(createdAt)}
            </time>
          ) : null}
        </div>
        {status ? (
          <p className="desk-msg__status" role="status">
            {status}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/**
 * Once a reply this page watched is finished and its verdict shows (after the
 * discussion, if there is one), scroll the conversation to its end, once per reply.
 * The SDK keeps a new question pinned to the top and never moves the view itself, so
 * without this a long answer ends below the fold.
 */
const SCROLLED = new Set<string>();
const FOLLOW_MS = 15_000;

function useScrollToAnswer(key: string, settled: boolean) {
  useEffect(() => {
    if (!settled || SCROLLED.has(key)) return;
    SCROLLED.add(key);
    const scroller = document.querySelector<HTMLElement>(
      ".str-agents__message-list__scroller",
    );
    if (!scroller) return;
    // Keep the end in view for a while: charts load their data and grow afterwards, and
    // the SDK pins the question to the top again when the reply is finalized, seconds
    // later. Any scroll, touch or key from the person hands the view back to them.
    // (No cleanup: following must not stop if React re-runs this effect.)
    let handedBack = false;
    const handBack = () => (handedBack = true);
    const inputs = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    inputs.forEach((type) =>
      scroller.addEventListener(type, handBack, { passive: true }),
    );
    const follow = () => {
      if (handedBack) return;
      const gap =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (gap > 4)
        scroller.scrollTo({
          top: scroller.scrollHeight,
          behavior: REDUCED_MOTION ? "auto" : "smooth",
        });
    };
    // Two frames first, so the verdict's Markdown is laid out before measuring.
    requestAnimationFrame(() => requestAnimationFrame(follow));
    const timer = window.setInterval(follow, 700);
    window.setTimeout(() => {
      window.clearInterval(timer);
      inputs.forEach((type) => scroller.removeEventListener(type, handBack));
    }, FOLLOW_MS);
  }, [key, settled]);
}

/**
 * Plays a discussion at the pace in debate.ts: by itself once, from the moment it is
 * complete, in a reply this page watched; and again whenever the owner asks.
 */
function useReplay(
  key: string,
  debate: ReturnType<typeof parseDebate>,
  autoStart: boolean,
) {
  const [now, setNow] = useState(() => performance.now());
  const total = debate ? replayDurationMs(debate) : 0;

  if (debate && autoStart && !REPLAY_STARTED.has(key) && !SKIPPED.has(key)) {
    REPLAY_STARTED.set(key, performance.now());
  }
  const started = REPLAY_STARTED.get(key);
  const elapsed = started === undefined ? 0 : now - started;
  const done =
    !debate ||
    started === undefined ||
    SKIPPED.has(key) ||
    REDUCED_MOTION ||
    elapsed >= total;

  useEffect(() => {
    if (done) return;
    const timer = window.setInterval(() => setNow(performance.now()), 40);
    return () => window.clearInterval(timer);
  }, [done]);

  return {
    done,
    frame: debate && !done ? frameAt(debate, elapsed) : undefined,
    skip: () => {
      SKIPPED.add(key);
      setNow(performance.now());
    },
    again: () => {
      const at = performance.now();
      SKIPPED.delete(key);
      REPLAY_STARTED.set(key, at);
      REPLAYS.set(key, (REPLAYS.get(key) ?? 0) + 1);
      setNow(at);
    },
  };
}

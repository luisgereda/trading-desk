/**
 * The analysts' table: who sits at it, and the `desk-debate` block the desk writes
 * at the top of an answer that used its analysts, which the stage plays back.
 */

export type AgentId = "desk" | "news" | "fundamentals" | "bull" | "bear";

export type Agent = {
  readonly id: AgentId;
  readonly name: string;
  /** What the status line says while it works and the tool sent no progress text. */
  readonly working: string;
};

/** The desk first, then the analysts in the order they usually speak. */
export const AGENTS: readonly Agent[] = [
  { id: "desk", name: "Desk", working: "Working it out…" },
  { id: "news", name: "News", working: "Reading the news…" },
  { id: "fundamentals", name: "Fundamentals", working: "Checking the numbers…" },
  { id: "bull", name: "Bull", working: "Making the case for…" },
  { id: "bear", name: "Bear", working: "Making the case against…" },
];

export const AGENT_BY_ID: Readonly<Record<AgentId, Agent>> = Object.fromEntries(
  AGENTS.map((agent) => [agent.id, agent]),
) as Record<AgentId, Agent>;

/** The hand-off tools in agents/desk/agent.yaml, and who answers each. */
const TOOL_AGENT: Readonly<Record<string, AgentId>> = {
  ask_news_analyst: "news",
  ask_fundamentals_analyst: "fundamentals",
  ask_bull: "bull",
  ask_bear: "bear",
};

export function agentOfTool(toolName: string): AgentId | undefined {
  return TOOL_AGENT[toolName];
}

export type DebateLine = { readonly speaker: AgentId; readonly text: string };
export type Debate = { readonly subject: string; readonly lines: readonly DebateLine[] };

export const DEBATE_LANGUAGE = "desk-debate";
const FENCE = "```" + DEBATE_LANGUAGE;
const MAX_LINES = 8;
const MAX_LINE_CHARS = 280;

/**
 * Reads the first finished `desk-debate` block in a reply's text. Undefined while
 * there is none, or while its closing fence has not streamed in yet.
 *
 * ```desk-debate
 * ICLR
 * news: Two analyst upgrades this week.
 * desk: Buy, 3%.
 * ```
 */
export function parseDebate(text: string): Debate | undefined {
  const start = text.indexOf(FENCE);
  if (start < 0) return undefined;
  const bodyStart = text.indexOf("\n", start);
  if (bodyStart < 0) return undefined;
  const end = text.indexOf("\n```", bodyStart);
  if (end < 0) return undefined;

  let subject = "";
  const lines: DebateLine[] = [];
  for (const raw of text.slice(bodyStart + 1, end).split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^([a-z]+)\s*:\s*(.+)$/i.exec(line);
    const speaker = match?.[1]?.toLowerCase();
    if (match && speaker && speaker in AGENT_BY_ID) {
      if (lines.length < MAX_LINES) {
        lines.push({ speaker: speaker as AgentId, text: match[2]!.slice(0, MAX_LINE_CHARS) });
      }
    } else if (!subject && lines.length === 0) {
      subject = line.slice(0, 60);
    }
  }
  return lines.length > 0 ? { subject, lines } : undefined;
}

/** Whether a reply's text has started a `desk-debate` block, finished or not. */
export function hasDebateStart(text: string): boolean {
  return text.includes(FENCE);
}

/*
 * Playback. Each line starts with a short lead while the camera turns to the speaker,
 * types out at a reading pace, then holds briefly before the next speaker. Progress
 * is computed from the time the replay began, so a reply that is scrolled away and
 * back resumes where it was instead of starting over.
 */
const LEAD_MS = 600;
const MS_PER_CHAR = 14;
const MIN_TYPE_MS = 500;
const MAX_TYPE_MS = 2200;
const HOLD_MS = 600;

export function typingMs(line: DebateLine): number {
  return Math.min(MAX_TYPE_MS, Math.max(MIN_TYPE_MS, line.text.length * MS_PER_CHAR));
}

export function replayDurationMs(debate: Debate): number {
  return debate.lines.reduce((total, line) => total + LEAD_MS + typingMs(line) + HOLD_MS, 0);
}

export type ReplayFrame = {
  /** The line being said, or `lines.length` once all are shown. */
  readonly index: number;
  /** True during the lead, before the line starts typing. */
  readonly entering: boolean;
  /** How many characters of that line show. */
  readonly chars: number;
  readonly done: boolean;
};

export function frameAt(debate: Debate, elapsedMs: number): ReplayFrame {
  let left = Math.max(0, elapsedMs);
  for (let index = 0; index < debate.lines.length; index++) {
    const line = debate.lines[index]!;
    if (left < LEAD_MS) return { index, entering: true, chars: 0, done: false };
    left -= LEAD_MS;
    const typing = typingMs(line);
    if (left < typing) {
      return { index, entering: false, chars: Math.ceil((left / typing) * line.text.length), done: false };
    }
    left -= typing;
    if (left < HOLD_MS) return { index, entering: false, chars: line.text.length, done: false };
    left -= HOLD_MS;
  }
  return { index: debate.lines.length, entering: false, chars: 0, done: true };
}

/**
 * The line from which everyone meets at the table: the desk's last line, where it
 * gives the verdict. Before it, each analyst speaks from its own desk.
 */
export function gatherIndex(debate: Debate): number {
  for (let i = debate.lines.length - 1; i >= 0; i--) {
    if (debate.lines[i]!.speaker === "desk") return i;
  }
  return debate.lines.length;
}

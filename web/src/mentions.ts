import { useSyncExternalStore } from "react";
import type { MessageComposerState } from "@stream-io/stream-agents-react";
import { AGENTS, AGENT_BY_ID, type AgentId } from "./stage/debate";

/*
 * Talking to one analyst: a question that starts with its name, such as "@News what
 * moved the stock?", goes to that analyst through the desk, and its answer comes back
 * signed with its name. The mention is plain text in the question, so the chat shows
 * who was asked and the desk's instructions can read it.
 */
const LEADING = new RegExp(
  `^\\s*@(${AGENTS.map((agent) => agent.name).join("|")})\\b[,:]?\\s*`,
  "i",
);

/** The agent a question is addressed to, when it starts with "@Name". */
export function mentionOf(text: string): AgentId | undefined {
  const name = LEADING.exec(text)?.[1]?.toLowerCase();
  return name
    ? AGENTS.find((agent) => agent.name.toLowerCase() === name)?.id
    : undefined;
}

export function withoutMention(text: string): string {
  return text.replace(LEADING, "");
}

/** The composer of the chat on screen, so the sidebar can write in it. */
let composer: MessageComposerState | undefined;
const listeners = new Set<() => void>();

export function setComposer(
  next: MessageComposerState | undefined,
  only?: MessageComposerState,
): void {
  // A composer that goes away clears only itself, not the one that replaced it.
  if (only && composer !== only) return;
  composer = next;
  listeners.forEach((listener) => listener());
}

/** Starts the question with the agent's name, or with none for the desk, and puts the cursor after it. */
export function talkTo(id: AgentId): void {
  if (!composer) return;
  const rest = withoutMention(composer.getSnapshot().text);
  composer.setText(id === "desk" ? rest : `@${AGENT_BY_ID[id].name} ${rest}`);
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      ".desk-chat textarea",
    );
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

function subscribe(onChange: () => void): () => void {
  let stop = composer?.subscribe(onChange);
  const swap = () => {
    stop?.();
    stop = composer?.subscribe(onChange);
    onChange();
  };
  listeners.add(swap);
  return () => {
    listeners.delete(swap);
    stop?.();
  };
}

/** The analyst the question being written is addressed to, if any. */
export function useTalkingTo(): AgentId | undefined {
  return useSyncExternalStore(subscribe, () =>
    mentionOf(composer?.getSnapshot().text ?? ""),
  );
}

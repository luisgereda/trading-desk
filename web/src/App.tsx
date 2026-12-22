import { useCallback, useEffect, useRef, useState } from "react";
import type { StreamAgents } from "@stream-io/stream-agents";
import type { AgentSessionState } from "@stream-io/stream-agents/chat";
import { useStateStore } from "@stream-io/stream-agents/react";
import {
  AgentSessionView,
  AIMarkdownPluginsProvider,
  isAnswering,
  MessageComposer,
  useAgentSessionState,
  type AIMarkdownPlugin,
  type MessageComposerProps,
} from "@stream-io/stream-agents-react";
import { AccountPanel } from "./AccountPanel";
import { MarketOverviewBlock } from "./charts/MarketOverview";
import { StockChartBlock } from "./charts/StockChart";
import "./charts/charts.css";
import { DeskDataContext, useDeskData, type DeskStatus } from "./desk-data";
import { signIn } from "./session";
import { Sidebar } from "./Sidebar";
import { AgentAvatar } from "./AgentAvatar";
import { mentionOf, setComposer, talkTo, useTalkingTo } from "./mentions";
import { ROLES } from "./stage/call";
import { AGENT_BY_ID, DEBATE_LANGUAGE } from "./stage/debate";
import { DeskReply } from "./stage/DeskReply";
import "./stage/stage.css";
import { TRADE_LANGUAGE, TradeBlock } from "./TradeBlock";

const SUGGESTIONS = [
  "What are your top 3 to buy today?",
  "How is the market?",
  "Should I buy NVDA?",
  "European ideas",
];

/**
 * What the "Find trades" button asks. The desk's instructions send this to its
 * trades skill: scan, research the best three, and suggest a size for each buy,
 * which the owner orders with the Buy and Sell buttons under the verdict.
 */
const FIND_TRADES =
  "Find trades: scan the market, research the best three in full, and suggest a size for each buy.";

/**
 * Blocks the agent writes that the page draws: it names a ticker, and the chart
 * reads its figures from the desk server. Made once, outside any component.
 */
const PLUGINS: readonly AIMarkdownPlugin[] = [
  {
    codeBlocks: {
      "stock-chart": StockChartBlock,
      "market-overview": MarketOverviewBlock,
      // The Buy and Sell buttons under a verdict; the owner sets the size.
      [TRADE_LANGUAGE]: TradeBlock,
      // The analysts' table above the reply plays this block; the text shows nothing.
      [DEBATE_LANGUAGE]: () => null,
    },
  },
];

/**
 * The composer, with whom the question goes to. Clicking an agent in the sidebar
 * starts the question with "@Name"; after a question to an analyst is sent, the next
 * one starts with its name again, so the conversation carries on with it until the
 * owner removes the name.
 */
function Composer(props: MessageComposerProps) {
  const { composerState, state } = props;
  const to = useTalkingTo();
  const lastQuestion = useStateStore(state.state, (value) => {
    const question = value.messages.findLast(
      (message) => message.role === "user",
    );
    return { id: question?.id, text: question?.text };
  });

  useEffect(() => {
    setComposer(composerState);
    return () => setComposer(undefined, composerState);
  }, [composerState]);

  const seen = useRef(lastQuestion.id);
  useEffect(() => {
    if (lastQuestion.id === seen.current) return;
    seen.current = lastQuestion.id;
    const asked = mentionOf(lastQuestion.text ?? "");
    if (
      asked &&
      asked !== "desk" &&
      composerState &&
      !composerState.getSnapshot().text.trim()
    ) {
      composerState.setText(`@${AGENT_BY_ID[asked].name} `);
    }
  }, [lastQuestion.id, lastQuestion.text, composerState]);

  const analyst = to && to !== "desk" ? to : undefined;
  return (
    <div className="desk-composer">
      {analyst ? (
        <div className="desk-composer__to">
          <AgentAvatar id={analyst} size={20} />
          <span className="desk-composer__who">
            Talking to <strong>{AGENT_BY_ID[analyst].name}</strong>
            <span className="desk-composer__role">
              {" "}
              · {ROLES[analyst]}, through the desk
            </span>
          </span>
          <button
            type="button"
            className="desk-composer__clear"
            onClick={() => talkTo("desk")}
            aria-label={`Stop talking to ${AGENT_BY_ID[analyst].name} and ask the desk`}
            title="Ask the desk instead"
          >
            <i className="ri-close-line" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <MessageComposer
        {...props}
        placeholder={
          analyst
            ? `Ask ${AGENT_BY_ID[analyst].name} anything…`
            : "Ask your desk anything…"
        }
      />
    </div>
  );
}

/** Every desk reply gets the analysts' call above it when it used them. */
const COMPONENTS = {
  AssistantMessage: DeskReply,
  MessageComposer: Composer,
} as const;

/** Below these widths the account panel, then the sidebar, become drawers. */
const NARROW_PANEL = "(max-width: 1199px)";
const NARROW_SIDE = "(max-width: 767px)";
const narrow = (query: string) => window.matchMedia(query).matches;

export function App() {
  const [api, setApi] = useState<StreamAgents>();
  const [failure, setFailure] = useState<string>();
  const data = useDeskData();

  // Which conversation the chat shows: a new key starts a fresh one.
  const [chat, setChat] = useState<{ key: number; id?: string }>({ key: 0 });
  const [session, setSession] = useState<AgentSessionState>();
  const currentId =
    useStateStore(session?.state, (value) => ({ id: value.session?.id }))?.id ??
    chat.id;
  const answering =
    useStateStore(session?.state, (value) => ({
      on: isAnswering(value.status),
    }))?.on ?? false;

  // Desktop: the sidebar and the panel can be hidden. Narrow: each is a drawer.
  const [sideHidden, setSideHidden] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [panelHidden, setPanelHidden] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const closePanel = useCallback(() => setPanelOpen(false), []);
  const closeSide = useCallback(() => setSideOpen(false), []);

  // The chat list changes when a conversation starts and when an answer ends (the title comes then).
  const [listVersion, setListVersion] = useState(0);
  useEffect(() => {
    if (!answering) setListVersion((n) => n + 1);
  }, [currentId, answering]);

  useEffect(() => {
    let mounted = true;
    signIn().then(
      (client) => mounted && setApi(client),
      (error: unknown) =>
        mounted &&
        setFailure(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!sideOpen) return;
    const onKey = (event: KeyboardEvent) =>
      event.key === "Escape" && closeSide();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sideOpen, closeSide]);

  const openChat = (id: string | undefined) => {
    setChat((current) =>
      id !== undefined && id === currentId
        ? current
        : { key: current.key + 1, id },
    );
    setSideOpen(false);
  };
  const toggleSide = () =>
    narrow(NARROW_SIDE) ? setSideOpen((v) => !v) : setSideHidden((v) => !v);
  const togglePanel = () =>
    narrow(NARROW_PANEL) ? setPanelOpen(true) : setPanelHidden((v) => !v);

  return (
    <div
      className={`desk${sideHidden ? " desk--side-hidden" : ""}${panelHidden ? " desk--panel-hidden" : ""}`}
    >
      <Sidebar
        api={api}
        currentId={currentId}
        version={listVersion}
        onOpen={openChat}
        onNew={() => openChat(undefined)}
        onCollapse={toggleSide}
        onTalk={(id) => {
          talkTo(id);
          setSideOpen(false);
        }}
        open={sideOpen}
      />
      <button
        type="button"
        className={`desk-scrim desk-scrim--side${sideOpen ? " desk-scrim--open" : ""}`}
        onClick={closeSide}
        aria-label="Close the sidebar"
        tabIndex={-1}
      />

      <div className="desk-main">
        <header className="desk-topnav">
          <button
            type="button"
            className="desk-btn desk-btn--icon desk-topnav__side"
            onClick={toggleSide}
            aria-label="Show the sidebar"
            title="Show the sidebar"
          >
            <i className="ri-layout-left-line" aria-hidden="true" />
          </button>
          <h1>Trading desk</h1>
          <span className="desk-tag desk-tag--paper">
            <i className="ri-flask-line" aria-hidden="true" />
            Paper
          </span>
          <span className="desk-topnav__spacer" />
          <MarketStatus status={data.status} />
          <FindTradesButton session={session} />
          <button
            type="button"
            className="desk-btn desk-btn--icon desk-topnav__panel"
            onClick={togglePanel}
            aria-label={panelHidden ? "Show the account" : "Account"}
            aria-expanded={!panelHidden}
            title="Paper account"
          >
            <i className="ri-layout-right-line" aria-hidden="true" />
          </button>
        </header>

        <div className="desk-body">
          <main className="desk-chat">
            {failure ? (
              <p className="desk-notice" role="alert">
                Cannot reach the desk server ({failure}). Start it with{" "}
                <code>npm run server</code>.
              </p>
            ) : api ? (
              <DeskDataContext.Provider value={data}>
                <ChatPane
                  key={chat.key}
                  api={api}
                  sessionId={chat.id}
                  onSession={setSession}
                />
              </DeskDataContext.Provider>
            ) : (
              <p className="desk-notice">Connecting…</p>
            )}
            <p className="desk-chat__note">
              Paper trading simulation. No real orders are placed.
            </p>
          </main>

          <button
            type="button"
            className={`desk-scrim${panelOpen ? " desk-scrim--open" : ""}`}
            onClick={closePanel}
            aria-label="Close the account panel"
            tabIndex={-1}
          />
          <AccountPanel data={data} open={panelOpen} onClose={closePanel} />
        </div>
      </div>
    </div>
  );
}

/**
 * One conversation with the desk. A new chat opens its session with the first
 * question, so opening the page leaves no empty chat behind; an old one is
 * reattached with what was said in it.
 */
function ChatPane({
  api,
  sessionId,
  onSession,
}: {
  api: StreamAgents;
  sessionId: string | undefined;
  onSession: (state: AgentSessionState | undefined) => void;
}) {
  const handle = useRef(api.agent("desk")).current;
  const session = useAgentSessionState(handle, {
    sessionId,
    startsImmediately: sessionId !== undefined,
  });
  useEffect(() => {
    onSession(session);
    return () => onSession(undefined);
  }, [session, onSession]);

  if (!session) return <p className="desk-notice">Opening the desk…</p>;
  return (
    <AIMarkdownPluginsProvider plugins={PLUGINS}>
      <AgentSessionView
        className="desk-chat__view"
        state={session}
        suggestions={SUGGESTIONS}
        componentFactory={COMPONENTS}
      />
    </AIMarkdownPluginsProvider>
  );
}

const dayAndTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Whether the US market is open, from Alpaca's clock: orders are only sent while it is. */
function MarketStatus({ status }: { status: DeskStatus | undefined }) {
  const market = status?.market;
  if (!market) return null;
  const next = new Date(market.open ? market.next_close : market.next_open);
  return (
    <span
      className={`desk-market${market.open ? " desk-market--open" : ""}`}
      title={`${market.open ? "Closes" : "Opens"} ${dayAndTime.format(next)}`}
    >
      {market.open ? (
        <span className="desk-market__dot" aria-hidden="true" />
      ) : (
        <i className="ri-moon-line" aria-hidden="true" />
      )}
      <span className="desk-market__label">
        {market.open ? "Market open" : "Market closed"}
      </span>
    </span>
  );
}

/**
 * Asks the desk to run its trades routine in the chat, where the order cards show.
 * Off while the desk is still answering, so two runs never overlap.
 */
function FindTradesButton({
  session,
}: {
  session: AgentSessionState | undefined;
}) {
  const busy = useStateStore(session?.state, (value) => ({
    answering: isAnswering(value.status) || value.activeToolCalls.length > 0,
    connecting: value.connection.kind === "connecting",
  }));
  const disabled = !session || !busy || busy.answering || busy.connecting;
  return (
    <button
      type="button"
      className="desk-btn desk-btn--primary desk-btn--lg"
      disabled={disabled}
      onClick={() => session?.createResponse(FIND_TRADES)}
      aria-label="Find trades"
      title={
        busy?.answering
          ? "The desk is still answering"
          : "Scan, research the best three and propose the buys"
      }
    >
      <i className="ri-focus-3-line" aria-hidden="true" />
      <span className="desk-topnav__label">Find trades</span>
    </button>
  );
}

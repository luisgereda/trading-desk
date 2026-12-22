import { useCallback, useEffect, useRef, useState } from "react";
import type { Schemas, StreamAgents } from "@stream-io/stream-agents";
import { AgentAvatar } from "./AgentAvatar";
import { ROLES } from "./stage/call";
import { useTalkingTo } from "./mentions";
import { AGENTS, type AgentId } from "./stage/debate";
import LOGO from "./stage/call/stream-logo-dark.svg";

type Chat = Schemas["Session"];

const RECENT = 6;

/** The desk's conversations, pinned first, then the one answered last; or the ones matching a search. */
function useRecentChats(
  api: StreamAgents | undefined,
  version: number,
  search: string,
) {
  const [chats, setChats] = useState<readonly Chat[]>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!api) return;
    let current = true;
    const desk = api.agent("desk");
    const load = () =>
      (search.trim()
        ? desk.sessions.search(search.trim(), { limit: 20 })
        : desk.sessions.query({
            sort: [{ field: "pinned" }, { field: "last_message_at" }],
            limit: 30,
          })
      ).then(
        (page) => {
          if (!current) return;
          // A chat nobody wrote in yet has no title and no answer: nothing to go back to.
          setChats(
            page.items.filter((chat) => chat.title || chat.last_response_at),
          );
          setFailed(false);
        },
        () => current && setFailed(true),
      );
    const delay = search ? 250 : 0;
    const first = window.setTimeout(load, delay);
    // The title is written a few seconds after the first answer.
    const again = search ? undefined : window.setTimeout(load, 6_000);
    return () => {
      current = false;
      window.clearTimeout(first);
      if (again) window.clearTimeout(again);
    };
  }, [api, version, search, reload]);

  return {
    chats,
    failed,
    reload: useCallback(() => setReload((n) => n + 1), []),
  };
}

interface Props {
  api: StreamAgents | undefined;
  /** The conversation the chat shows, once it has one. */
  currentId: string | undefined;
  /** Changes when the list may have: a new conversation, or an answer finished. */
  version: number;
  onOpen: (id: string) => void;
  onNew: () => void;
  onCollapse: () => void;
  /** An agent was picked: the next question goes to it. */
  onTalk: (id: AgentId) => void;
  /** Set on a narrow screen, where the sidebar is a drawer. */
  open: boolean;
}

export function Sidebar({
  api,
  currentId,
  version,
  onOpen,
  onNew,
  onCollapse,
  onTalk,
  open,
}: Props) {
  const talkingTo = useTalkingTo();
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState("");
  const { chats, failed, reload } = useRecentChats(
    api,
    version,
    searching ? search : "",
  );
  const searchBox = useRef<HTMLInputElement>(null);
  const [all, setAll] = useState(false);
  // A few recent chats keep the desk team in view; the rest are one click away.
  const shown = all || searching ? chats : chats?.slice(0, RECENT);

  useEffect(() => {
    if (searching) searchBox.current?.focus();
  }, [searching]);

  const stopSearching = () => {
    setSearching(false);
    setSearch("");
  };

  return (
    <nav
      className={`side${open ? " side--open" : ""}`}
      aria-label="Chats and desk team"
    >
      <div className="side__top">
        <img className="side__logo" src={LOGO} alt="Stream" />
        <button
          type="button"
          className="desk-btn desk-btn--icon side__collapse"
          onClick={onCollapse}
          aria-label="Hide the sidebar"
          title="Hide the sidebar"
        >
          <i className="ri-layout-left-line" aria-hidden="true" />
        </button>
      </div>

      <div className="side__actions">
        <button type="button" className="side__new" onClick={onNew}>
          <i className="ri-add-line" aria-hidden="true" />
          New chat
        </button>
        <button
          type="button"
          className="side__search-btn"
          aria-label="Search chats"
          aria-pressed={searching}
          onClick={() => (searching ? stopSearching() : setSearching(true))}
        >
          <i
            className={searching ? "ri-close-line" : "ri-search-line"}
            aria-hidden="true"
          />
        </button>
      </div>

      <div className="side__scroll">
        {searching ? (
          <label className="side__search">
            <i className="ri-search-line" aria-hidden="true" />
            <input
              ref={searchBox}
              type="search"
              value={search}
              placeholder="Search chats"
              aria-label="Search chats"
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => event.key === "Escape" && stopSearching()}
            />
          </label>
        ) : null}

        <h2 className="side__heading">
          {searching && search.trim() ? "Results" : "Recent chats"}
        </h2>
        <ul className="side__chats">
          {shown?.map((chat) => (
            <ChatItem
              key={chat.id}
              chat={chat}
              api={api}
              current={chat.id === currentId}
              onOpen={onOpen}
              onChanged={(deleted) => {
                if (deleted && chat.id === currentId) onNew();
                reload();
              }}
            />
          ))}
        </ul>
        {!searching && chats && chats.length > RECENT ? (
          <button
            type="button"
            className="side__more"
            aria-expanded={all}
            onClick={() => setAll((value) => !value)}
          >
            {all ? "Show fewer" : `Show all ${chats.length}`}
          </button>
        ) : null}
        {failed ? (
          <p className="side__empty">Could not load the chats.</p>
        ) : chats && chats.length === 0 ? (
          <p className="side__empty">
            {search.trim() ? "No chat matches." : "No chats yet."}
          </p>
        ) : !chats ? (
          <p className="side__empty">Loading…</p>
        ) : null}

        <div className="side__heading side__heading--team">
          <h2>Desk team</h2>
          <span className="side__count">{AGENTS.length}</span>
        </div>
        <ul className="side__team">
          {AGENTS.map((agent) => (
            <li key={agent.id}>
              <button
                type="button"
                className="side__member"
                aria-pressed={(talkingTo ?? "desk") === agent.id}
                onClick={() => onTalk(agent.id)}
                title={
                  agent.id === "desk" ? "Ask the desk" : `Talk to ${agent.name}`
                }
              >
                <AgentAvatar id={agent.id} size={36} online />
                <span className="side__member-text">
                  <span className="side__member-name">{agent.name}</span>
                  <span className="side__member-role">{ROLES[agent.id]}</span>
                </span>
                <i className="ri-at-line side__member-at" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="side__user">
        <span className="side__initials" aria-hidden="true">
          TR
        </span>
        <span className="side__member-text">
          <span className="side__member-name">Trader</span>
          <span className="side__member-role">Alpaca paper account</span>
        </span>
      </div>
    </nav>
  );
}

function ChatItem({
  chat,
  api,
  current,
  onOpen,
  onChanged,
}: {
  chat: Chat;
  api: StreamAgents | undefined;
  current: boolean;
  onOpen: (id: string) => void;
  onChanged: (deleted: boolean) => void;
}) {
  const [menu, setMenu] = useState(false);
  const root = useRef<HTMLLIElement>(null);
  const title = chat.title || "Untitled chat";

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !root.current?.contains(event.target as Node)
      ) {
        setMenu(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  const sessions = api?.agent("desk").sessions;
  const pin = async () => {
    setMenu(false);
    await (
      chat.pinned_at ? sessions?.unpin(chat.id) : sessions?.pin(chat.id)
    )?.catch(() => undefined);
    onChanged(false);
  };
  const remove = async () => {
    setMenu(false);
    if (!window.confirm(`Delete “${title}”? Its messages are deleted with it.`))
      return;
    await sessions?.delete(chat.id).catch(() => undefined);
    onChanged(true);
  };

  return (
    <li
      ref={root}
      className={`side__chat${current ? " side__chat--current" : ""}${menu ? " side__chat--menu" : ""}`}
    >
      <button
        type="button"
        className="side__chat-open"
        onClick={() => onOpen(chat.id)}
        aria-current={current ? "page" : undefined}
        title={title}
      >
        <i className="ri-chat-3-line" aria-hidden="true" />
        <span className="side__chat-title">{title}</span>
        {chat.pinned_at ? (
          <i className="ri-pushpin-fill side__pin" aria-label="Pinned" />
        ) : null}
      </button>
      <button
        type="button"
        className="side__chat-more"
        aria-label={`More for ${title}`}
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((value) => !value)}
      >
        <i className="ri-more-line" aria-hidden="true" />
      </button>
      {menu ? (
        <div className="side__menu" role="menu">
          <button type="button" role="menuitem" onClick={pin}>
            <i
              className={chat.pinned_at ? "ri-unpin-line" : "ri-pushpin-line"}
              aria-hidden="true"
            />
            {chat.pinned_at ? "Unpin" : "Pin to top"}
          </button>
          <button
            type="button"
            role="menuitem"
            className="side__menu-danger"
            onClick={remove}
          >
            <i className="ri-delete-bin-line" aria-hidden="true" />
            Delete
          </button>
        </div>
      ) : null}
    </li>
  );
}

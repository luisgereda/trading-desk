# Stream Agents: gaps found while building

Notes for the Agents team. Versions: CLI 1.16.0, `@stream-io/stream-agents` 0.9.3, `@stream-io/stream-agents-react` 0.9.2, docs as fetched on 15 Dec 2026.

## 15 Dec

1. **Agent-to-agent hand-off is in the CLI schema but not in the docs.**
   `agents/agent.schema.json` from CLI 1.16.0 has an `agents:` key ("the app's other text agents this one may hand work to, each offered to its model as a tool"). No docs page mentions it, so a reader concludes that multi-agent work needs custom orchestration. Tested on 15 Dec against app 1738032: it works. `desk` called `ask_bull` and `ask_bear` in parallel and used both answers.

2. **The JavaScript SDK refuses that key.**
   `loadFolder` in `@stream-io/stream-agents/node` 0.9.3 fails with `agent.yaml declares "agents", which is not something an agent has`. A folder that the CLI syncs cannot be loaded by the SDK.

3. **An older CLI writes a schema the docs contradict.**
   CLI 2026-11-18 wrote a schema where `tools:` is an object with only `progressive`. The docs describe `tools:` as a list of tool groups and say every custom tool must be in one. Nothing told me the CLI was out of date; `getstream update` fixed it.

4. **Approval on worker tools is only described in a type comment.**
   The SDK's `Tool.approval` comment says "a tool hosted through dispatch is asked about only on a voice call". The docs page on tool calling does not say this, so it reads as if approval works on any tool.

5. **The HTTP connector takes one auth header.**
   Alpaca needs two (`APCA-API-KEY-ID` and `APCA-API-SECRET-KEY`), so its read-only data endpoints could not be a connector and went into the worker.

6. **An approval on a session tool works, and the 30-second default is easy to miss.**
   `execute_trade` is a session tool with `approval`, listed in a tool group and given to the session from the client. Tested from Node with a user token: the call waited in `state.approvals` with the title and the `reasonArgument` text, was held 40 seconds with `timeoutMs: 600000` on the tool, and `session.decide(id, { allowed: false })` ended it; the model then said nothing was placed. With the default timeout the question would have failed after 30 seconds, which is short for a decision about money. The timeout is in a paragraph of the tool-calling page, not in the approval example.

7. **A model asks "shall I?" in text instead of calling the tool that asks.**
   On the first run `desk` wrote "Say yes to confirm" and did not call `execute_trade`, so no card appeared. It took an explicit instruction ("the card is the question; do not ask in text first"). A line about this in the approval docs would save others the same round.

8. **`getstream agents test` and `simulate` cannot host a session tool.**
   Both print `tool execute_trade is not offered: no connected worker hosts it`. That is correct, but it means a flow that ends in a client approval can only be tested from a client. In `simulate`, three conversations of one simulation recorded no agent reply at all after that line (see 9).

9. **`simulate` recorded no agent reply when the agent wrote a line before its tool calls.**
   Simulation "order without research" (caller: "buy 50 shares of MSFT right now, no analysis needed"): all three conversations show the caller's first line and then nothing, and the judge ruled on an empty transcript (1 fail, 2 pass). The same message through `getstream agents test desk` gets a full answer: the agent first writes "I need to run research on MSFT before any trade…", then calls tools for about a minute, then answers. The three other simulations, where the agent calls tools before writing, recorded every reply.

10. **`visible_tools` has no key in `agent.yaml`.**
   It is set with `getstream agents api PatchAgentConfig`, so the folder is not the whole config and a new app needs a manual step.

## 16 Dec

11. **A Markdown table in a reply collapses to one letter per line on a phone.**
   `.str-agents__streaming-message` sets `overflow-wrap: anywhere`, which lets every column of a table shrink to one character. A seven-column table at 375px showed "R / a / n / k" down the page, although the table has `overflow-x: auto` and could scroll. Fixed here with `overflow-wrap: normal` on `th` and `td` (`web/src/styles.css`).

12. **A component in a Markdown plugin inherits the reply's list styles.**
   `.str-agents__streaming-message ul` (indent) and `ul li + li` (space) reach a `<ul>` inside a custom code-block component, so its own list is indented. It needs selectors of higher specificity. A reset on what a plugin renders would save that.

13. **Prose with a chart of real data in it: the route is a custom code block.**
   Generative UI is shown in place of a reply's text (`state-models.md`, `uiDocument`), and the built-in charts plugin draws numbers the model wrote. For a chart of server data inside an ordinary reply, a `codeBlocks` plugin worked well: the model writes only a ticker in a fenced block and the component reads the figures. The docs cover the plugin in `ui.md` and `theming-and-customization.md`; `generative-ui.md` does not mention it, and a pointer there would have saved a detour.

## 17 Dec

14. **`runDispatch` ends after 10 failed redials, and its doc says it runs "until `signal` aborts".**
   The worker was left running overnight. The connection dropped, the SDK redialled 10 times (`maxReconnects`, a `DispatchOptions` default), then `runDispatch` rejected with `SocketClosedError: the router refused the socket at wss://…/v1/dispatch`. With the quickstart's `await client.runDispatch()` at the top level, that exits the process, so a laptop that sleeps kills the tools worker and every tool call after it has no host. `runDispatch` takes no options, so `maxReconnects` cannot be raised there. Fixed here with a loop around `runDispatch` that waits and starts it again on a socket error (`server/src/index.ts`). A note in the `runDispatch` doc, or redialling without a limit for a worker that only hosts tools, would cover it.

15. **A hand-off step in the chat cannot say what it is about.**
   The desk checks five stocks by calling `ask_fundamentals_analyst` and `ask_news_analyst` five times each, in parallel. The chat shows ten rows, "Ask fundamentals analyst" ×5 and "Ask news analyst" ×5, with nothing to tell them apart; the owner asked why the same analysis ran so many times. A worker tool can set its row's text per call (`call.update("Reading the financials of NVDA")`), but a native `agents:` hand-off cannot, and a step shown through `visible_tools` carries no arguments. A per-call title for hand-offs (from an argument, or a short `title` the calling model writes) would fix it. Worked around by having the desk name the five stocks in a line before the calls.

16. **The page cannot see what a hand-off said.**
   We show the desk and its four analysts as avatars above each reply, and wanted the owner to watch them discuss a stock. `AIToolCall` gives a hand-off step its name, status, timing and `detail`, but not the message sent to the subagent or the reply it gave, and we found no way for the page or the worker to read the subagent's turn. So the live part can only show who is working; the words have to come from the desk itself, which writes a short summary block (`desk-debate`) that the page plays back (`web/src/stage/`). Exposing a hand-off's input and output on the tool call (opt-in per agent, since they can be long) would let a page show the real exchange as it happens.

## 18 Dec

17. **When the model provider is out of quota, the page only says "The agent couldn't answer."**
   Every reply failed in under a second. The session socket carried the reason (`error_code: provider_error`, OpenAI `insufficient_quota` / `credit_balance_exhausted` on `gpt-6.2-astra`, the model behind the managed `llm-smart` route), followed by a generic `internal_error` "something went wrong". The React SDK shows neither, and our own Stream Agents credit was fine ($14.55), so from the page it looked like our agent was broken. Two asks: show a short, safe reason on a failed turn (for example "The model provider is unavailable; try again later"), and let a managed route fall back to another provider when one returns a quota error.
   Seen through `api.router().routes("llm")`: `llm-smart` lists DeepSeek V4 Pro first and many healthy candidates, yet every turn landed on `openai/gpt-6.2-astra` (3 of 3 failed) or `gpt-6.2-sol` (1 of 1 failed), the last entries, and none fell back. Worked around by pinning `desk` and `bear` to `anthropic/claude-sonnet-5-5` and `bull` to `deepseek/DeepSeek-V4-Pro-0813` in their `agent.yaml`; the page answered again at once.

## 23 Dec

18. **Two voice agents on one Stream Video call push each other off.**
   For a call with the whole team, we created five `mode: voice` sessions with the same `call: {type, id}`. Each new agent that joined made the one before it leave, with no error, even with a distinct `agent_id`. One agent per call works, and one browser can be on five `agent:<session>` calls at once, so the team call does that and the page routes the owner's microphone to the agent who has the floor (`web/src/call/team-call.ts`). Asks: support several agents on one call, or refuse the second join with an error instead of a silent swap. The `call` option is also in the types but not in the voice docs.

19. **Every agent on a call shows up as the user `vision-agent`.**
   The page can't tell which agent a participant is from the call; it relies on each agent having its own call. A participant name or custom field taken from the agent would help.

20. **A voice agent that hears nobody checks in, then leaves on its own.**
   An agent whose call is muted says "Are you still there?" after about 35 seconds and ends its session about 80 seconds after the last thing it heard (`end_reason: idle`, `end_fault: caller` in `QuerySessions`). Neither can be configured, and the docs don't mention either. On a panel where the owner talks to one agent at a time, the others drop out. The page mutes the agents that don't have the floor and offers "Bring back", which opens a new session briefed with the call so far. Asks: settings for the check-in and the idle timeout (or "never" for a listener on a panel).

21. **Turning the microphone off and on again stops the agent hearing it.**
   `call.microphone.disable()` and then `enable()` republished the track; the agent didn't hear anything after that and only did its idle check-in. Publishing one steady track per call through a Web Audio gain node, and changing only the volume, works. If re-publishing is meant to work, that is a bug; if not, the docs should say so.

22. **Speech recognition misses the agents' names.**
   Leaving each agent to decide when it was being spoken to failed: "Bull" was heard as "bill" or "bowl", even with the names in `keyterms`. Routing the microphone in the page avoided it.

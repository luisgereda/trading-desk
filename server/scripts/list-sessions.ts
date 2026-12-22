// Lists the trader's latest desk sessions: what the "Recent chats" list would show.
import { StreamAgents } from "@stream-io/stream-agents";

const stream = new StreamAgents();
const page = await stream.agent("desk").sessions.query({
  filter: { user_id: process.env.DESK_USER_ID ?? "trader" },
  limit: 8,
});
for (const s of page.items ?? []) {
  console.log(
    JSON.stringify({
      id: s.id.slice(0, 8),
      title: s.title,
      summary: s.summary?.slice(0, 60),
      description: s.description?.slice(0, 60),
      state: s.state,
      created: s.created_at,
      last: s.last_response_at,
      pinned: s.pinned_at,
    }),
  );
}
console.log(Object.keys(page));

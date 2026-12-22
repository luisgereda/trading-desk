import { StreamAgents } from "@stream-io/stream-agents";

async function open(): Promise<StreamAgents> {
  const response = await fetch("/api/config");
  if (!response.ok) throw new Error(`the desk server answered ${response.status}`);
  const { apiKey, userId } = (await response.json()) as { apiKey: string; userId: string };

  const api = new StreamAgents({ apiKey });
  // The SDK calls this again before the token expires.
  await api.setUser(userId, async () => {
    const token = await fetch("/api/agent-token");
    if (!token.ok) throw new Error(`no token: the desk server answered ${token.status}`);
    return token.text();
  });
  return api;
}

let signedIn: Promise<StreamAgents> | undefined;

/** One client for the page, however often React mounts the app. */
export function signIn(): Promise<StreamAgents> {
  signedIn ??= open().catch((error) => {
    signedIn = undefined;
    throw error;
  });
  return signedIn;
}

import { useState } from "react";
import type { GroupState } from "@trade-rush/shared";
import { marketSocket, inviteToGroup, respondToInvite, splitGroup, type GroupResult } from "../lib/socketClient";
import { useStore } from "../store/createStore";
import { defaultGroup, marketStore } from "../store/marketStore";
import { sessionStore } from "../store/sessionStore";

const NOT_CONNECTED = "You are offline. Nothing was sent.";

/** Your group as the server last said, and the calls that change it, one at a time. */
export function useGroup(): {
  group: GroupState;
  pending: boolean;
  /** Why the last call failed, or null; cleared when the next call starts. */
  error: string | null;
  invite: (teamName: string) => Promise<GroupResult>;
  respond: (inviteId: string, accept: boolean) => Promise<GroupResult>;
  split: () => Promise<GroupResult>;
} {
  const stored = useStore(marketStore, (state) => state.group);
  const teamName = useStore(sessionStore, (session) => session?.teamName ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(call: (socket: NonNullable<ReturnType<typeof marketSocket>>) => Promise<GroupResult>) {
    const socket = marketSocket();
    setPending(true);
    setError(null);
    const result: GroupResult = socket ? await call(socket) : { ok: false, error: NOT_CONNECTED };
    setPending(false);
    if (!result.ok) setError(result.error);
    return result;
  }

  return {
    group: stored ?? defaultGroup(teamName),
    pending,
    error,
    invite: (name) => run((socket) => inviteToGroup(socket, { teamName: name })),
    respond: (inviteId, accept) => run((socket) => respondToInvite(socket, { inviteId, accept })),
    // A fresh id per press, never reused: a resend after a lost answer is the user's call.
    split: () => run((socket) => splitGroup(socket, { requestId: crypto.randomUUID() })),
  };
}

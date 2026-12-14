import { useEffect, useState } from "react";
import type { AdminResult, ClientToServerEvents } from "@trade-rush/shared";
import { createMarketSocket, marketSocket, sendAdmin } from "../lib/socketClient";
import { addItem, resetFeed, setRecent } from "../store/feedStore";
import { applyHalt, applyHalts, patchMarket, resetMarket } from "../store/marketStore";
import { applyOrganizerState, organizerStore, resetOrganizer, setConnection } from "../store/organizerStore";
import { useStore } from "../store/createStore";
import { logout, sessionStore } from "../store/sessionStore";

type AdminEvent = Extract<keyof ClientToServerEvents, `admin:${string}` | `round:${string}`>;
type Payload<E extends AdminEvent> = Omit<Parameters<ClientToServerEvents[E]>[0], "requestId">;

/**
 * Connects the organizer's socket for as long as the caller is mounted, and empties what it fed
 * afterwards. Call it once, from the organizer view. The server sends the full snapshot on every connect.
 */
export function useOrganizer(): {
  state: ReturnType<typeof organizerStore.get>["state"];
  connection: ReturnType<typeof organizerStore.get>["connection"];
  /** True while any action is awaiting its answer. */
  pending: boolean;
  /** Sent once with a fresh request id; an unconfirmed answer is never resent from here. */
  send: <E extends AdminEvent>(event: E, payload: Payload<E>) => Promise<AdminResult>;
} {
  const token = useStore(sessionStore, (session) => session?.token);
  const state = useStore(organizerStore, (stored) => stored.state);
  const connection = useStore(organizerStore, (stored) => stored.connection);
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    if (!token) return;
    const socket = createMarketSocket(token);
    socket.on("connect", () => setConnection("connected"));
    socket.on("disconnect", () => setConnection("offline"));
    socket.on("connect_error", (error) => {
      if (error.message === "unauthorized") logout();
    });
    socket.on("admin:state", applyOrganizerState);
    socket.on("market:status", ({ tradingOpen }) => patchMarket({ tradingOpen }));
    socket.on("feed:recent", setRecent);
    socket.on("feed:item", addItem);
    socket.on("halts:recent", applyHalts);
    socket.on("halt:update", applyHalt);
    socket.connect();
    return () => {
      socket.off();
      socket.disconnect();
      resetOrganizer();
      resetMarket();
      resetFeed();
    };
  }, [token]);

  async function send<E extends AdminEvent>(event: E, payload: Payload<E>): Promise<AdminResult> {
    const socket = marketSocket();
    if (!socket) return { ok: false, error: "You are offline. Nothing was sent." };
    setWaiting((count) => count + 1);
    try {
      return await sendAdmin(socket, event, payload);
    } finally {
      setWaiting((count) => count - 1);
    }
  }

  return { state, connection, pending: waiting > 0, send };
}

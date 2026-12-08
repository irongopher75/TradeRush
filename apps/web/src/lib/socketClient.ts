import { io, type Socket } from "socket.io-client";
import type {
  CancelOrderPayload,
  ClientToServerEvents,
  OrderAck,
  ServerToClientEvents,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import { SERVER_URL } from "./serverUrl";

const ACK_TIMEOUT_MS = 10_000;

export type MarketClient = Socket<ServerToClientEvents, ClientToServerEvents>;
export type OrderResult = Parameters<OrderAck>[0];

/** Not yet connected: attach listeners, then call `connect()`. */
export function createMarketSocket(token: string): MarketClient {
  const socket: MarketClient = io(SERVER_URL, { auth: { token }, autoConnect: false });
  // socket.io holds back an emit made on a link that has silently died, and sends it on the
  // next connection. An order must never go out late, so what is held is dropped.
  socket.on("disconnect", () => {
    socket.sendBuffer = [];
  });
  return socket;
}

/** Sends only while connected, so nothing is queued for later. */
async function send(socket: MarketClient, emit: () => Promise<OrderResult>): Promise<OrderResult> {
  if (!socket.connected) return { ok: false, error: "You are offline. Nothing was sent." };
  try {
    return await emit();
  } catch {
    // The server may have acted on it, so this must not read as a plain failure.
    return {
      ok: false,
      error: "No reply from the server. Check your open orders before trying again.",
    };
  }
}

export const submitOrder = (socket: MarketClient, payload: SubmitOrderPayload) =>
  send(socket, () => socket.timeout(ACK_TIMEOUT_MS).emitWithAck("order:submit", payload));

export const cancelOrder = (socket: MarketClient, payload: CancelOrderPayload) =>
  send(socket, () => socket.timeout(ACK_TIMEOUT_MS).emitWithAck("order:cancel", payload));

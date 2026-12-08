import { io, type Socket } from "socket.io-client";
import {
  ORDER_TTL_MS,
  type CancelOrderPayload,
  type ClientToServerEvents,
  type OrderResult,
  type ServerToClientEvents,
  type SubmitOrderPayload,
} from "@trade-rush/shared";
import { SERVER_URL } from "./serverUrl";

const ACK_TIMEOUT_MS = 10_000;

export type MarketClient = Socket<ServerToClientEvents, ClientToServerEvents>;
export type { OrderResult };

/**
 * How far each socket's server clock is ahead of this device's. A sample falls short by the time
 * it spent on its way, so the largest one is the closest.
 */
const clockOffsets = new WeakMap<MarketClient, number>();

function sampleClock(socket: MarketClient, serverTime: number | undefined) {
  if (serverTime === undefined) return;
  const offset = serverTime - Date.now();
  clockOffsets.set(socket, Math.max(offset, clockOffsets.get(socket) ?? offset));
}

/** Not yet connected: attach listeners, then call `connect()`. */
export function createMarketSocket(token: string): MarketClient {
  const socket: MarketClient = io(SERVER_URL, { auth: { token }, autoConnect: false });
  socket.on("market:status", ({ serverTime }) => sampleClock(socket, serverTime));
  // Drops what socket.io held back for a link it had found dead. It cannot recall what was already
  // handed to a stalled connection, which may still arrive: for that, each order has a deadline.
  socket.on("disconnect", () => {
    socket.sendBuffer = [];
  });
  return socket;
}

/** Sends only while connected, so nothing is queued for later. */
async function send(
  socket: MarketClient,
  emit: () => Promise<OrderResult & { serverTime?: number }>,
): Promise<OrderResult> {
  if (!socket.connected) return { ok: false, error: "You are offline. Nothing was sent." };
  try {
    const answer = await emit();
    sampleClock(socket, answer.serverTime);
    return answer;
  } catch {
    // The server may have acted on it, so this must not read as a plain failure.
    return {
      ok: false,
      error: "No reply from the server. Check My shares and Open orders before trying again.",
    };
  }
}

/** The order with the latest moment it may be executed, once the server's clock is known. */
function withDeadline(socket: MarketClient, payload: SubmitOrderPayload): SubmitOrderPayload {
  const offset = clockOffsets.get(socket);
  if (offset === undefined) return payload;
  return { ...payload, expiresAt: Date.now() + offset + ORDER_TTL_MS };
}

export const submitOrder = (socket: MarketClient, payload: SubmitOrderPayload) =>
  send(socket, () =>
    socket.timeout(ACK_TIMEOUT_MS).emitWithAck("order:submit", withDeadline(socket, payload)),
  );

export const cancelOrder = (socket: MarketClient, payload: CancelOrderPayload) =>
  send(socket, () => socket.timeout(ACK_TIMEOUT_MS).emitWithAck("order:cancel", payload));

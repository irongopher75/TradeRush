import { io, type Socket } from "socket.io-client";
import type {
  BankResult,
  CancelOrderPayload,
  ClientToServerEvents,
  LoanPayload,
  OrderResult,
  ServerToClientEvents,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import { SERVER_URL } from "./serverUrl";

export type MarketClient = Socket<ServerToClientEvents, ClientToServerEvents>;
export type { BankResult, OrderResult };

export const SUBMIT_LOST =
  "Connection lost. Your order may still go through. Check My shares and Open orders before trying again.";
export const CANCEL_LOST = "Connection lost. Check Open orders to see whether it was cancelled.";
export const BORROW_LOST =
  "Connection lost. The loan may still have gone through. Check your debt before borrowing again.";
export const REPAY_LOST =
  "Connection lost. The repayment may still have gone through. Check your debt before repaying again.";

/** Not yet connected: attach listeners, then call `connect()`. */
export function createMarketSocket(token: string): MarketClient {
  const socket: MarketClient = io(SERVER_URL, { auth: { token }, autoConnect: false });
  // Drops what socket.io held back for a link it had found dead, so it is never sent on the next
  // connection. Runs before socket.io fails the answers still awaited.
  socket.on("disconnect", () => {
    socket.sendBuffer = [];
  });
  return socket;
}

/**
 * Sends only while connected, so nothing is queued for later, and waits for the answer however
 * long it takes. socket.io fails the wait when the connection drops: the server may still act on
 * what it received, so that must not read as a plain failure.
 */
async function send<Result extends OrderResult | BankResult>(
  socket: MarketClient,
  emit: () => Promise<Result>,
  lost: string,
): Promise<Result | { ok: false; error: string }> {
  if (!socket.connected) return { ok: false, error: "You are offline. Nothing was sent." };
  try {
    return await emit();
  } catch {
    return { ok: false, error: lost };
  }
}

export const submitOrder = (socket: MarketClient, payload: SubmitOrderPayload) =>
  send(socket, () => socket.emitWithAck("order:submit", payload), SUBMIT_LOST);

export const cancelOrder = (socket: MarketClient, payload: CancelOrderPayload) =>
  send(socket, () => socket.emitWithAck("order:cancel", payload), CANCEL_LOST);

/** Sent once: a lost answer is never resent, since the server may already have acted on it. */
export const borrow = (socket: MarketClient, payload: LoanPayload): Promise<BankResult> =>
  send(socket, () => socket.emitWithAck("loan:borrow", payload), BORROW_LOST);

export const repay = (socket: MarketClient, payload: LoanPayload): Promise<BankResult> =>
  send(socket, () => socket.emitWithAck("loan:repay", payload), REPAY_LOST);

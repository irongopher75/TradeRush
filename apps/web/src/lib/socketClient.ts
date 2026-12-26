import { io, type Socket } from "socket.io-client";
import type {
  AdminResult,
  BankResult,
  CancelOrderPayload,
  ClientToServerEvents,
  GroupInvitePayload,
  GroupRespondPayload,
  GroupResult,
  GroupSplitPayload,
  LoanPayload,
  OrderResult,
  ServerToClientEvents,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import { applyGroup } from "../store/marketStore";
import { applyRound, resetRound } from "../store/roundStore";
import { SERVER_URL } from "./serverUrl";

export type MarketClient = Socket<ServerToClientEvents, ClientToServerEvents>;
export type { BankResult, GroupResult, OrderResult };

export const SUBMIT_LOST =
  "Connection lost. Your order may still go through. Check My shares and Open orders before trying again.";
export const CANCEL_LOST = "Connection lost. Check Open orders to see whether it was cancelled.";
export const BORROW_LOST =
  "Connection lost. The loan may still have gone through. Check your debt before borrowing again.";
export const REPAY_LOST =
  "Connection lost. The repayment may still have gone through. Check your debt before repaying again.";

export const INVITE_LOST =
  "Connection lost. The invitation may still have been sent. Check your group before inviting again.";
export const RESPOND_LOST = "Connection lost. Check your group to see whether your answer went through.";
export const ADMIN_LOST = "could not be confirmed, check the state";
export const SPLIT_LOST = "Connection lost. Check your group to see whether it was split.";

/** The restarts this page last saw; a different number means what is on screen was undone. */
let epoch: number | null = null;

/** The socket of the latest `createMarketSocket`: there is one at a time, for the signed-in participant. */
let current: MarketClient | null = null;
export const marketSocket = (): MarketClient | null => current;

/** Not yet connected: attach listeners, then call `connect()`. */
export function createMarketSocket(token: string): MarketClient {
  const socket: MarketClient = io(SERVER_URL, { auth: { token }, autoConnect: false });
  current = socket;
  socket.on("group:state", applyGroup);
  // Every connection is told the round; one account never sees what the last one was told.
  resetRound();
  socket.on("round:state", applyRound);
  // A restart put money, shares and prices back: every screen reads everything again.
  socket.on("market:epoch", (seen) => {
    if (epoch !== null && seen !== epoch) window.location.reload();
    epoch = seen;
  });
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
async function send<Result extends OrderResult | BankResult | GroupResult>(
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

export const inviteToGroup = (socket: MarketClient, payload: GroupInvitePayload): Promise<GroupResult> =>
  send(socket, () => socket.emitWithAck("group:invite", payload), INVITE_LOST);

export const respondToInvite = (socket: MarketClient, payload: GroupRespondPayload): Promise<GroupResult> =>
  send(socket, () => socket.emitWithAck("group:respond", payload), RESPOND_LOST);

/** Sent once: a lost answer is never resent, since the server may already have acted on it. */
export const splitGroup = (socket: MarketClient, payload: GroupSplitPayload): Promise<GroupResult> =>
  send(socket, () => socket.emitWithAck("group:split", payload), SPLIT_LOST);

const ADMIN_TIMEOUT_MS = 8_000;

type AdminEvent = Extract<keyof ClientToServerEvents, `admin:${string}` | `round:${string}`>;
type AdminPayload<E extends AdminEvent> = Omit<Parameters<ClientToServerEvents[E]>[0], "requestId">;

/**
 * An organizer action with a fresh request id, sent once. No answer within 8 seconds, or a dropped
 * connection, reads as unconfirmed and is never resent: the server may already have acted.
 */
export async function sendAdmin<E extends AdminEvent>(
  socket: MarketClient,
  event: E,
  payload: AdminPayload<E>,
): Promise<AdminResult> {
  if (!socket.connected) return { ok: false, error: "You are offline. Nothing was sent." };
  try {
    const timed = socket.timeout(ADMIN_TIMEOUT_MS) as unknown as {
      emitWithAck(event: string, payload: unknown): Promise<AdminResult>;
    };
    return await timed.emitWithAck(event, { ...payload, requestId: crypto.randomUUID() });
  } catch {
    return { ok: false, error: ADMIN_LOST };
  }
}

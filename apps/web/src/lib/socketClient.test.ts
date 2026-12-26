import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupState, SubmitOrderPayload } from "@trade-rush/shared";
import { marketStore } from "../store/marketStore";
import { applyRound, roundStore } from "../store/roundStore";
import {
  BORROW_LOST,
  CANCEL_LOST,
  REPAY_LOST,
  INVITE_LOST,
  RESPOND_LOST,
  SPLIT_LOST,
  ADMIN_LOST,
  SUBMIT_LOST,
  borrow,
  cancelOrder,
  createMarketSocket,
  inviteToGroup,
  marketSocket,
  respondToInvite,
  splitGroup,
  repay,
  sendAdmin,
  submitOrder,
} from "./socketClient";

const payload: SubmitOrderPayload = { stockId: "a", side: "buy", type: "market", quantity: 1 };
const OFFLINE = { ok: false, error: "You are offline. Nothing was sent." };

/** A private part of socket.io's client, driven here as the network would. */
type Internals = {
  packet: (packet: { id?: number }) => void;
  onack(packet: { id: number; data: unknown[] }): void;
  onclose(reason: string): void;
  onconnect(id: string): void;
};

/** A real client socket that believes it is connected, with what it puts on the wire recorded. */
function wired() {
  const socket = createMarketSocket("t1");
  const internals = socket as unknown as Internals;
  socket.connected = true;
  socket.io.engine = { _hasPingExpired: () => false } as never;
  const sent = vi.fn<(packet: { id?: number }) => void>();
  internals.packet = sent;
  return { socket, internals, sent };
}

describe("submitOrder and cancelOrder", () => {
  afterEach(() => vi.useRealTimers());

  it("refuses an order while offline instead of queueing it", async () => {
    const emitWithAck = vi.fn();
    const socket = { connected: false, emitWithAck } as never;
    expect(await submitOrder(socket, payload)).toEqual(OFFLINE);
    expect(await cancelOrder(socket, { stockId: "a", orderId: "o1" })).toEqual(OFFLINE);
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it("passes the server's answer through", async () => {
    const answer = { ok: false, error: "Not enough cash." };
    const emitWithAck = vi.fn(() => Promise.resolve(answer));
    expect(await submitOrder({ connected: true, emitWithAck } as never, payload)).toEqual(answer);
    expect(emitWithAck).toHaveBeenCalledWith("order:submit", payload);
  });

  it("keeps waiting for a slow answer, well past ten seconds", async () => {
    vi.useFakeTimers();
    const { socket, internals, sent } = wired();
    const settled = vi.fn();
    const result = submitOrder(socket, payload).then((answer) => {
      settled();
      return answer;
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).not.toHaveBeenCalled();

    const answer = { ok: true, order: { id: "o1" } };
    internals.onack({ id: sent.mock.lastCall![0].id!, data: [answer] });
    expect(await result).toEqual(answer);
  });

  it("says the order may still go through when the connection drops while waiting, and never sends it again", async () => {
    const { socket, internals, sent } = wired();
    const result = submitOrder(socket, payload);

    internals.onclose("transport close");
    expect(await result).toEqual({ ok: false, error: SUBMIT_LOST });

    internals.onconnect("again");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("says to check open orders when the connection drops during a cancel", async () => {
    const { socket, internals } = wired();
    const result = cancelOrder(socket, { stockId: "a", orderId: "o1" });

    internals.onclose("transport close");
    expect(await result).toEqual({ ok: false, error: CANCEL_LOST });
  });
});

describe("borrow and repay", () => {
  const loan = { requestId: "r1", amount: 500 };

  it("refuses while offline instead of queueing", async () => {
    const emitWithAck = vi.fn();
    const socket = { connected: false, emitWithAck } as never;
    expect(await borrow(socket, loan)).toEqual(OFFLINE);
    expect(await repay(socket, loan)).toEqual(OFFLINE);
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it("sends the request with its id and passes the answer through", async () => {
    const answer = { ok: true, amount: 500 };
    const emitWithAck = vi.fn(() => Promise.resolve(answer));
    const socket = { connected: true, emitWithAck } as never;
    expect(await borrow(socket, loan)).toEqual(answer);
    expect(await repay(socket, loan)).toEqual(answer);
    expect(emitWithAck.mock.calls).toEqual([
      ["loan:borrow", loan],
      ["loan:repay", loan],
    ]);
  });

  it("says to check the debt when the connection drops while waiting, and never sends it again", async () => {
    const { socket, internals, sent } = wired();
    const borrowed = borrow(socket, loan);
    internals.onclose("transport close");
    expect(await borrowed).toEqual({ ok: false, error: BORROW_LOST });
    internals.onconnect("again");
    expect(sent).toHaveBeenCalledTimes(1);

    const { socket: other, internals: otherInternals } = wired();
    const repaid = repay(other, loan);
    otherInternals.onclose("transport close");
    expect(await repaid).toEqual({ ok: false, error: REPAY_LOST });
  });
});

describe("createMarketSocket", () => {
  it("sends the token in the handshake and waits to be told to connect", () => {
    const socket = createMarketSocket("t1");
    expect(socket.auth).toEqual({ token: "t1" });
    expect(socket.active).toBe(false);
  });

  // socket.io-client holds an emit back when the link has silently died (a phone waking up),
  // and would send it on the next connection.
  it("never sends an order held back by a dead connection", async () => {
    const socket = createMarketSocket("t1");
    socket.connected = true;
    socket.io.engine = { _hasPingExpired: () => true } as never;

    const result = submitOrder(socket, payload);
    expect(socket.sendBuffer).toHaveLength(1);
    (socket as unknown as Internals).onclose("ping timeout");

    expect(socket.sendBuffer).toHaveLength(0);
    expect(await result).toEqual({ ok: false, error: SUBMIT_LOST });
  });
});

describe("group calls", () => {
  it("refuses while offline instead of queueing", async () => {
    const emitWithAck = vi.fn();
    const socket = { connected: false, emitWithAck } as never;
    expect(await inviteToGroup(socket, { teamName: "B" })).toEqual(OFFLINE);
    expect(await respondToInvite(socket, { inviteId: "i1", accept: true })).toEqual(OFFLINE);
    expect(await splitGroup(socket, { requestId: "r1" })).toEqual(OFFLINE);
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it("sends each event with its payload and passes the answer through", async () => {
    const answer = { ok: true, done: "Done." };
    const emitWithAck = vi.fn(() => Promise.resolve(answer));
    const socket = { connected: true, emitWithAck } as never;
    expect(await inviteToGroup(socket, { teamName: "B" })).toEqual(answer);
    expect(await respondToInvite(socket, { inviteId: "i1", accept: false })).toEqual(answer);
    expect(await splitGroup(socket, { requestId: "r1" })).toEqual(answer);
    expect(emitWithAck.mock.calls).toEqual([
      ["group:invite", { teamName: "B" }],
      ["group:respond", { inviteId: "i1", accept: false }],
      ["group:split", { requestId: "r1" }],
    ]);
  });

  it("says to check the group when the connection drops while waiting, and never resends", async () => {
    const { socket, internals, sent } = wired();
    const result = splitGroup(socket, { requestId: "r1" });
    internals.onclose("transport close");
    expect(await result).toEqual({ ok: false, error: SPLIT_LOST });
    internals.onconnect("again");
    expect(sent).toHaveBeenCalledTimes(1);

    const { socket: other, internals: otherInternals } = wired();
    const invited = inviteToGroup(other, { teamName: "B" });
    otherInternals.onclose("transport close");
    expect(await invited).toEqual({ ok: false, error: INVITE_LOST });

    const { socket: third, internals: thirdInternals } = wired();
    const responded = respondToInvite(third, { inviteId: "i", accept: true });
    thirdInternals.onclose("transport close");
    expect(await responded).toEqual({ ok: false, error: RESPOND_LOST });
  });

  it("keeps the group the server sends, and exposes the latest socket", () => {
    const socket = createMarketSocket("t1");
    expect(marketSocket()).toBe(socket);
    const group: GroupState = { onBreak: false, captain: "A", isCaptain: false, members: [], invites: [] };
    (socket as unknown as { emitReserved(e: string, g: GroupState): void }).emitReserved("group:state", group);
    expect(marketStore.get().group).toEqual(group);
  });
});

describe("sendAdmin", () => {
  afterEach(() => vi.useRealTimers());

  it("refuses while offline instead of queueing", async () => {
    const timeout = vi.fn();
    expect(await sendAdmin({ connected: false, timeout } as never, "admin:open", {})).toEqual(OFFLINE);
    expect(timeout).not.toHaveBeenCalled();
  });

  it("adds a fresh request id to each call and passes the answer through", async () => {
    const { socket, internals, sent } = wired();
    const first = sendAdmin(socket, "admin:break", { on: true });
    const second = sendAdmin(socket, "admin:break", { on: true });
    const [a, b] = sent.mock.calls.map(([packet]) => packet as { id: number; data: [string, { requestId: string }] });
    expect(a!.data[0]).toBe("admin:break");
    expect(a!.data[1]).toMatchObject({ on: true });
    expect(a!.data[1].requestId).not.toBe(b!.data[1].requestId);
    const done = { ok: true, done: "Break on." };
    internals.onack({ id: a!.id, data: [done] });
    internals.onack({ id: b!.id, data: [done] });
    expect(await first).toEqual(done);
    expect(await second).toEqual(done);
  });

  it("reads an answer that does not come within 8 seconds as unconfirmed, and never resends", async () => {
    vi.useFakeTimers();
    const { socket, sent } = wired();
    const result = sendAdmin(socket, "admin:open", {});
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await result).toEqual({ ok: false, error: ADMIN_LOST });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("reads a dropped connection as unconfirmed", async () => {
    const { socket, internals } = wired();
    const result = sendAdmin(socket, "admin:open", {});
    internals.onclose("transport close");
    expect(await result).toEqual({ ok: false, error: ADMIN_LOST });
  });
});

describe("round:state", () => {
  it("fills the round store from any new socket, which starts with none", () => {
    applyRound({ phase: "running", label: "Session 1, block 1", remainingMs: 1_000, session: 1, unlocked: [] });
    const { socket } = wired();
    expect(roundStore.get()).toBeNull();

    const round = { phase: "paused", label: "Session 1, break 1", remainingMs: 2_000, session: 1, unlocked: [] } as const;
    socket.listeners("round:state").forEach((listener) => listener({ ...round, unlocked: [] }));

    expect(roundStore.get()).toEqual({ ...round, unlocked: [] });
  });
});

describe("market:epoch", () => {
  it("reloads the page only once the number of restarts changes, across reconnecting sockets", () => {
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload });
    const tell = (socket: ReturnType<typeof wired>["socket"], epoch: number) =>
      socket.listeners("market:epoch").forEach((listener) => listener(epoch));

    const first = wired().socket;
    tell(first, 0);
    tell(first, 0);
    expect(reload).not.toHaveBeenCalled();
    tell(wired().socket, 1);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

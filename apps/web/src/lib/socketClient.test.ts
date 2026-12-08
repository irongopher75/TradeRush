import { afterEach, describe, expect, it, vi } from "vitest";
import { ORDER_TTL_MS, type SubmitOrderPayload } from "@trade-rush/shared";
import { cancelOrder, createMarketSocket, submitOrder } from "./socketClient";

const payload: SubmitOrderPayload = { stockId: "a", side: "buy", type: "market", quantity: 1 };
const OFFLINE = { ok: false, error: "You are offline. Nothing was sent." };
const NO_REPLY = {
  ok: false,
  error: "No reply from the server. Check My shares and Open orders before trying again.",
};

describe("submitOrder and cancelOrder", () => {
  it("refuses an order while offline instead of queueing it", async () => {
    const emit = vi.fn();
    const socket = { connected: false, timeout: () => ({ emitWithAck: emit }) } as never;
    expect(await submitOrder(socket, payload)).toEqual(OFFLINE);
    expect(await cancelOrder(socket, { stockId: "a", orderId: "o1" })).toEqual(OFFLINE);
    expect(emit).not.toHaveBeenCalled();
  });

  it("warns to check shares and open orders when no reply arrives", async () => {
    const socket = {
      connected: true,
      timeout: () => ({ emitWithAck: () => Promise.reject(new Error("timeout")) }),
    };
    expect(await submitOrder(socket as never, payload)).toEqual(NO_REPLY);
  });

  it("passes the server's answer through, allowing ten seconds for it", async () => {
    const answer = { ok: false, error: "Not enough cash." };
    const emitWithAck = vi.fn(() => Promise.resolve(answer));
    const timeout = vi.fn(() => ({ emitWithAck }));
    expect(await submitOrder({ connected: true, timeout } as never, payload)).toEqual(answer);
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(emitWithAck).toHaveBeenCalledWith("order:submit", payload);
  });
});

describe("order deadline", () => {
  const SENT_AT = 5_000_000;
  afterEach(() => vi.restoreAllMocks());

  /** A socket whose clock reads `now`, and the payloads it sends. */
  function connected(ack: object = { ok: false, error: "No." }) {
    const now = vi.spyOn(Date, "now").mockReturnValue(SENT_AT);
    const socket = createMarketSocket("t1");
    socket.connected = true;
    const emitWithAck = vi.fn((..._sent: unknown[]) => Promise.resolve(ack));
    vi.spyOn(socket, "timeout").mockReturnValue({ emitWithAck } as never);
    const status = (serverTime: number) =>
      socket.listeners("market:status").forEach((hear) => hear({ tradingOpen: true, serverTime }));
    const sent = async () => {
      await submitOrder(socket, payload);
      return emitWithAck.mock.lastCall![1];
    };
    return { socket, status, sent, emitWithAck, now };
  }

  it("sends none until the server's clock has been heard", async () => {
    const { sent } = connected();
    expect(await sent()).toStrictEqual(payload);
  });

  it("is on the server's clock, by the sample that was least delayed", async () => {
    const { status, sent } = connected();
    status(SENT_AT + 60_000);
    status(SENT_AT + 59_000);

    expect(await sent()).toEqual({ ...payload, expiresAt: SENT_AT + 60_000 + ORDER_TTL_MS });
  });

  it("learns the server's clock from an answer to an order too", async () => {
    const { sent, emitWithAck } = connected({ ok: false, error: "No.", serverTime: SENT_AT - 200 });

    await sent();
    expect(emitWithAck.mock.lastCall![1]).toStrictEqual(payload);

    expect(await sent()).toEqual({ ...payload, expiresAt: SENT_AT - 200 + ORDER_TTL_MS });
  });

  it("adds no deadline to a cancel", async () => {
    const { socket, status, emitWithAck } = connected();
    status(SENT_AT);

    await cancelOrder(socket, { stockId: "a", orderId: "o1" });

    expect(emitWithAck.mock.lastCall![1]).toStrictEqual({ stockId: "a", orderId: "o1" });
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
    (socket as unknown as { onclose(reason: string): void }).onclose("ping timeout");

    expect(socket.sendBuffer).toHaveLength(0);
    expect(await result).toEqual(NO_REPLY);
  });
});

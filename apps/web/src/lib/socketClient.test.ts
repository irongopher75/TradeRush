import { describe, expect, it, vi } from "vitest";
import type { SubmitOrderPayload } from "@trade-rush/shared";
import { cancelOrder, createMarketSocket, submitOrder } from "./socketClient";

const payload: SubmitOrderPayload = { stockId: "a", side: "buy", type: "market", quantity: 1 };
const OFFLINE = { ok: false, error: "You are offline. Nothing was sent." };
const NO_REPLY = {
  ok: false,
  error: "No reply from the server. Check your open orders before trying again.",
};

describe("submitOrder and cancelOrder", () => {
  it("refuses an order while offline instead of queueing it", async () => {
    const emit = vi.fn();
    const socket = { connected: false, timeout: () => ({ emitWithAck: emit }) } as never;
    expect(await submitOrder(socket, payload)).toEqual(OFFLINE);
    expect(await cancelOrder(socket, { stockId: "a", orderId: "o1" })).toEqual(OFFLINE);
    expect(emit).not.toHaveBeenCalled();
  });

  it("warns to check open orders when no reply arrives", async () => {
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

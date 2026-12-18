import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUSPENDED_MESSAGE, type Company, type PortfolioSnapshot, type RoundBroadcast, type Session } from "@trade-rush/shared";
import { ApiError, apiClient } from "../lib/apiClient";
import { createMarketSocket } from "../lib/socketClient";
import { feedStore, resetFeed } from "../store/feedStore";
import { marketStore, resetMarket } from "../store/marketStore";
import { applyRound, resetRound, roundStore } from "../store/roundStore";
import { logoutNotice, sessionStore } from "../store/sessionStore";
import { useSocket } from "./useSocket";

vi.mock("../lib/socketClient", async (original) => ({
  ...(await original<typeof import("../lib/socketClient")>()),
  createMarketSocket: vi.fn(),
}));

/** Stands in for the server's end of one connection. */
class FakeSocket {
  connected = false;
  emit = vi.fn();
  emitWithAck = vi.fn(() => Promise.resolve({ ok: false, error: "Not enough cash." }));
  timeout = () => ({ emitWithAck: this.emitWithAck });
  private handlers: Record<string, (payload?: unknown) => void> = {};
  on(event: string, handler: (payload?: unknown) => void) {
    this.handlers[event] = handler;
  }
  off() {
    this.handlers = {};
  }
  connect = vi.fn();
  disconnect = vi.fn(() => {
    this.connected = false;
  });
  receive(event: string, payload?: unknown) {
    if (event === "connect") this.connected = true;
    if (event === "disconnect") this.connected = false;
    act(() => this.handlers[event]?.(payload));
  }
  subscribed(): unknown[] {
    return this.emit.mock.calls.filter(([e]) => e === "stock:subscribe").map(([, id]) => id);
  }
}

const company = (id: string) => ({ id, openingPrice: 100 }) as Company;
const portfolio = { id: "p", cash: 5, holdings: {} } as PortfolioSnapshot;
const session = (token: string): Session => ({ token, teamName: token, role: "participant" });

let sockets: FakeSocket[];
const companies = vi.spyOn(apiClient, "companies");
const trades = vi.spyOn(apiClient, "trades");

function mount(token = "t1") {
  sessionStore.set(() => session(token));
  const hook = renderHook(({ token }) => useSocket(token), { initialProps: { token } });
  return { ...hook, socket: sockets[0]! };
}

beforeEach(() => {
  resetMarket();
  resetFeed();
  resetRound();
  sockets = [];
  vi.mocked(createMarketSocket).mockImplementation(() => {
    sockets.push(new FakeSocket());
    return sockets.at(-1) as never;
  });
  companies.mockReset().mockResolvedValue([company("a"), company("b")]);
  trades.mockReset().mockResolvedValue([]);
});

describe("useSocket", () => {
  it("subscribes to every company on each connect", async () => {
    const { socket } = mount();
    expect(socket.connect).toHaveBeenCalled();
    await waitFor(() => expect(marketStore.get().companies).toHaveLength(2));
    expect(socket.subscribed()).toEqual([]);

    socket.receive("connect");
    expect(socket.subscribed()).toEqual(["a", "b"]);
    socket.receive("disconnect");
    expect(marketStore.get().connected).toBe(false);
    socket.receive("connect");
    expect(socket.subscribed()).toEqual(["a", "b", "a", "b"]);
    expect(companies).toHaveBeenCalledTimes(1);
  });

  it("loads each company's saved trade history once, not on every reconnect, and retries after a failure", async () => {
    const saved = { id: "old", stockId: "a", buyOrderId: "b", sellOrderId: "s", price: 99, quantity: 1, executedAt: 1 };
    trades.mockImplementation(async (_token, stockId) => {
      if (stockId === "b") throw new ApiError(0, "offline");
      return [saved];
    });
    const { socket } = mount();
    await waitFor(() => expect(marketStore.get().companies).toHaveLength(2));
    socket.receive("connect");
    await waitFor(() => expect(marketStore.get().trades.a).toEqual([saved]));
    socket.receive("disconnect");
    socket.receive("connect");
    expect(trades.mock.calls.filter(([, id]) => id === "a")).toHaveLength(1);
    expect(trades.mock.calls.filter(([, id]) => id === "b")).toHaveLength(2);
  });

  it("subscribes once when the companies arrive after the connection", async () => {
    const { socket } = mount();
    socket.receive("connect");
    await waitFor(() => expect(socket.subscribed()).toEqual(["a", "b"]));
    expect(companies).toHaveBeenCalledTimes(1);
  });

  it("keeps the data through a dropped connection", async () => {
    const { socket } = mount();
    socket.receive("connect");
    socket.receive("market:status", { tradingOpen: true });
    socket.receive("portfolio:update", portfolio);
    socket.receive("orders:open", []);
    socket.receive("book:update", { stockId: "a", bids: [], asks: [] });
    socket.receive("disconnect");
    expect(marketStore.get()).toMatchObject({
      connected: false,
      tradingOpen: true,
      portfolio,
      openOrders: [],
      books: { a: { stockId: "a" } },
    });
  });

  it("logs out when the server refuses the token", () => {
    const { socket } = mount();
    socket.receive("connect_error", new Error("websocket error"));
    expect(sessionStore.get()).not.toBeNull();
    socket.receive("connect_error", new Error("unauthorized"));
    expect(sessionStore.get()).toBeNull();
  });

  it("logs out when another login for the team takes over", () => {
    const { socket } = mount();
    socket.receive("session:replaced");
    expect(sessionStore.get()).toBeNull();
  });

  it("logs out with the reason when the organizer suspends the team, live or at connect", () => {
    const first = mount();
    first.socket.receive("account:suspended");
    expect(sessionStore.get()).toBeNull();
    expect(logoutNotice.get()).toBe(SUSPENDED_MESSAGE);

    logoutNotice.set(() => null);
    const second = mount();
    second.socket.receive("connect_error", new Error("suspended"));
    expect(sessionStore.get()).toBeNull();
    expect(logoutNotice.get()).toBe(SUSPENDED_MESSAGE);
  });

  it("logs out when the company list refuses the token", async () => {
    companies.mockRejectedValue(new ApiError(401, "Please log in again."));
    mount();
    await waitFor(() => expect(sessionStore.get()).toBeNull());
  });

  it("reports a failed company load and loads again on request", async () => {
    companies.mockRejectedValueOnce(new ApiError(0, "Cannot reach the server."));
    const { result, socket } = mount();
    socket.receive("connect");
    await waitFor(() => expect(marketStore.get().error).toBe("Cannot reach the server."));

    act(() => result.current.reloadCompanies());
    expect(marketStore.get().error).toBeNull();
    await waitFor(() => expect(socket.subscribed()).toEqual(["a", "b"]));
  });

  it("loads the companies again on reconnect if they never arrived", async () => {
    companies.mockRejectedValueOnce(new ApiError(0, "Cannot reach the server."));
    const { socket } = mount();
    await waitFor(() => expect(marketStore.get().error).not.toBeNull());
    socket.receive("connect");
    await waitFor(() => expect(socket.subscribed()).toEqual(["a", "b"]));
  });

  it("clears the market on leaving, so the next account starts empty", async () => {
    const { socket, unmount } = mount();
    socket.receive("portfolio:update", portfolio);
    unmount();
    expect(socket.disconnect).toHaveBeenCalled();
    expect(marketStore.get()).toMatchObject({ portfolio: null, companies: null });
  });

  it("starts a clean connection for another account, ignoring the old one's replies", async () => {
    let refuseOld!: (error: Error) => void;
    companies.mockReturnValueOnce(new Promise((_resolve, reject) => (refuseOld = reject)));
    const { socket, rerender } = mount("t1");
    socket.receive("portfolio:update", portfolio);

    act(() => sessionStore.set(() => session("t2")));
    rerender({ token: "t2" });
    expect(socket.disconnect).toHaveBeenCalled();
    expect(marketStore.get().portfolio).toBeNull();
    expect(createMarketSocket).toHaveBeenLastCalledWith("t2");

    await act(async () => refuseOld(new ApiError(401, "Please log in again.")));
    expect(sessionStore.get()?.token).toBe("t2");
  });

  it("sends orders on the live socket and refuses them while it is down", async () => {
    const { result, socket } = mount();
    const draft = { stockId: "a", side: "buy", type: "market", quantity: 1 } as const;
    const offline = { ok: false, error: "You are offline. Nothing was sent." };
    expect(await result.current.submit(draft)).toEqual(offline);
    expect(await result.current.cancel({ stockId: "a", orderId: "o" })).toEqual(offline);
    expect(socket.emitWithAck).not.toHaveBeenCalled();

    socket.receive("connect");
    expect(await result.current.submit(draft)).toMatchObject({ error: "Not enough cash." });
    expect(socket.emitWithAck).toHaveBeenCalledWith("order:submit", draft);
  });

  it("marks a company as sending while an order or cancel for it awaits its answer", async () => {
    const { result, socket } = mount();
    socket.receive("connect");
    const answers: ((value: unknown) => void)[] = [];
    socket.emitWithAck.mockImplementation(() => new Promise((resolve) => answers.push(resolve)) as never);

    let placed!: Promise<unknown>;
    let cancelled!: Promise<unknown>;
    act(() => {
      placed = result.current.submit({ stockId: "a", side: "buy", type: "market", quantity: 1 });
      cancelled = result.current.cancel({ stockId: "a", orderId: "o" });
    });
    expect(marketStore.get().sending).toEqual({ a: 2 });

    await act(async () => {
      answers[0]!({ ok: false, error: "No." });
      await placed;
    });
    expect(marketStore.get().sending).toEqual({ a: 1 });
    await act(async () => {
      answers[1]!({ ok: false, error: "No." });
      await cancelled;
    });
    expect(marketStore.get().sending).toEqual({});
  });

  it("feeds the halts and margin call notices into the market store", () => {
    const { socket } = mount();
    const halt = { stockId: "a", until: null, reason: "manual" };
    socket.receive("halts:recent", { halts: [halt], serverNow: Date.now() });
    expect(marketStore.get().halts).toEqual({ a: halt });
    socket.receive("halt:update", { stockId: "a", halt: null, serverNow: Date.now() });
    expect(marketStore.get().halts).toEqual({});

    const notice = (id: string) => ({ id, at: 1, repaid: 1, sold: [], covered: [], ratioBefore: 1, ratioAfter: 2, finished: true });
    socket.receive("margin:recent", [notice("n1")]);
    socket.receive("margin:call", notice("n2"));
    expect(marketStore.get().marginCalls.map(({ id }) => id)).toEqual(["n1", "n2"]);
  });

  it("borrows and repays with a new request id for each action, and never while offline", async () => {
    const { result, socket } = mount();
    const offline = { ok: false, error: "You are offline. Nothing was sent." };
    expect(await result.current.borrow(100)).toEqual(offline);
    expect(socket.emitWithAck).not.toHaveBeenCalled();

    socket.receive("connect");
    socket.emitWithAck.mockResolvedValue({ ok: true, amount: 100 } as never);
    expect(await result.current.borrow(100)).toEqual({ ok: true, amount: 100 });
    await result.current.borrow(100);
    await result.current.repay(50);
    const calls = socket.emitWithAck.mock.calls as unknown as [string, { requestId: string; amount: number }][];
    expect(calls.map(([event, { amount }]) => [event, amount])).toEqual([
      ["loan:borrow", 100],
      ["loan:borrow", 100],
      ["loan:repay", 50],
    ]);
    expect(new Set(calls.map(([, { requestId }]) => requestId)).size).toBe(3);
  });

  it("feeds the feed store and empties it on unmount and on a change of account", () => {
    const item = { id: "i1", type: "news", headline: "h", postedAt: 1 };
    const { socket, rerender, unmount } = mount("t1");
    socket.receive("feed:recent", [item]);
    expect(feedStore.get().items).toEqual([item]);
    socket.receive("feed:item", { ...item, id: "i2" });
    expect(feedStore.get().unread).toBe(1);
    socket.receive("dividend:received", { itemId: "i1", stockId: "a", amount: 5 });
    expect(feedStore.get().receipts).toEqual({ i1: 5 });

    rerender({ token: "t2" });
    expect(feedStore.get()).toEqual({ items: null, unread: 0, receipts: {} });
    sockets[1]!.receive("feed:recent", [item]);
    unmount();
    expect(feedStore.get().items).toBeNull();
  });


  it("forgets the round on leaving", () => {
    const round: RoundBroadcast = {
      phase: "running",
      label: "Session 1, block 1",
      remainingMs: 1000,
      session: 1,
      unlocked: [],
    };
    const { unmount } = mount();
    applyRound(round);
    expect(roundStore.get()).toEqual(round);
    unmount();
    expect(roundStore.get()).toBeNull();
  });
});

import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server as SocketIOServer } from "socket.io";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../db/client.js";
import { createSocketServer } from "../../ws/index.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

type Ack = { ok: boolean; error?: string; order?: { id: string } };

describe("realtime order flow", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: SocketIOServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    market = await createMarket([
      { name: "alice", cash: 1000, shares: 0 },
      { name: "bob", cash: 1000, shares: 10 },
    ]);
    httpServer = createServer();
    io = createSocketServer(httpServer, { ...market, corsOrigin: "*" });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  function next<T>(socket: ClientSocket, event: string): Promise<T> {
    return new Promise((resolve) => socket.once(event, resolve));
  }

  function send(socket: ClientSocket, event: string, payload: unknown): Promise<Ack> {
    return socket.timeout(10000).emitWithAck(event, payload);
  }

  /** Connects and returns the socket plus the snapshots a (re)connecting client resyncs from. */
  async function join(name: string) {
    const socket = ioClient(`http://localhost:${port}`, {
      auth: { entityId: market!.ids[name], role: "participant" },
      forceNew: true,
    });
    sockets.push(socket);
    const portfolio = next<{ cash: number; holdings: Record<string, number> }>(socket, "portfolio:update");
    const openOrders = next<{ id: string }[]>(socket, "orders:open");
    const snapshots = await Promise.all([portfolio, openOrders]);

    const book = next<{ bids: unknown[]; asks: unknown[] }>(socket, "book:update");
    const trades = next<{ trades: { quantity: number; price: number }[] }>(socket, "trades:recent");
    socket.emit("stock:subscribe", market!.stockId);

    return { socket, portfolio: snapshots[0], openOrders: snapshots[1], book: await book, trades: await trades };
  }

  it("resyncs a client with everything it missed while disconnected", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const bob = await join("bob");

    const bid = await send(alice.socket, "order:submit", {
      stockId, side: "buy", type: "limit", price: 100, quantity: 5,
    });
    expect(bid.ok).toBe(true);
    alice.socket.disconnect();

    // While alice is away: her bid fills, and bob rests a new ask.
    for (const [quantity, price] of [[5, 100], [2, 130]]) {
      const ack = await send(bob.socket, "order:submit", { stockId, side: "sell", type: "limit", price, quantity });
      expect(ack.ok).toBe(true);
    }
    const bobBook = next(bob.socket, "book:update");
    bob.socket.emit("stock:subscribe", stockId);

    const back = await join("alice");

    expect(back.portfolio.cash).toBe(500);
    expect(back.portfolio.holdings[stockId]).toBe(5);
    expect(back.openOrders).toEqual([]);
    expect(back.book).toEqual(await bobBook);
    expect(back.book.asks).toHaveLength(1);
    expect(back.trades.trades).toMatchObject([{ quantity: 5, price: 100 }]);
  });

  it("sends a participant their own mistake but never an internal error", async () => {
    const bob = await join("bob");
    const order = { side: "buy", type: "limit", price: 1, quantity: 1 };
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await send(bob.socket, "order:submit", null)).toEqual({
      ok: false,
      error: "Malformed order request.",
    });
    expect(logged).not.toHaveBeenCalled();

    // No such stock: the database refuses the write.
    expect(await send(bob.socket, "order:submit", { ...order, stockId: "no-such-stock" })).toEqual({
      ok: false,
      error: "Your order could not be placed. Try again.",
    });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("rejects malformed orders and cancels of someone else's order", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const bob = await join("bob");
    const valid = { stockId, side: "sell", type: "limit", price: 140, quantity: 1 };

    for (const payload of [
      null,
      { ...valid, side: "hold" },
      { ...valid, type: "stop" },
      { ...valid, quantity: 1.5 },
      { ...valid, quantity: "1" },
      { ...valid, price: 100.005 },
      { ...valid, stockId: 7 },
    ]) {
      expect(await send(bob.socket, "order:submit", payload)).toMatchObject({ ok: false });
    }

    const ask = await send(bob.socket, "order:submit", valid);
    const foreign = await send(alice.socket, "order:cancel", { stockId, orderId: ask.order!.id });
    expect(foreign).toMatchObject({ ok: false });
    expect(await send(bob.socket, "order:cancel", { stockId, orderId: "missing" })).toMatchObject({ ok: false });
    expect(await send(bob.socket, "order:cancel", null)).toMatchObject({ ok: false });
    expect(await send(bob.socket, "order:cancel", { stockId, orderId: ask.order!.id })).toMatchObject({ ok: true });
  });
});

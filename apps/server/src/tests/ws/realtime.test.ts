import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { BookSnapshot, PortfolioSnapshot } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { broadcastMarketStatus } from "../../realtime/broadcast.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, groupsFor, haltsFor, createMarket, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

type Ack = { ok: boolean; error?: string; order?: { id: string } };
type Status = { tradingOpen: boolean };

const SECRET = "test-secret";

function tokenFor(entityId: string, secret = SECRET): string {
  return signToken({ entityId, role: "participant", teamName: "Test team" }, secret);
}

const adminToken = (role: "admin" | "participant" = "admin") => signToken({ role, teamName: "Org" }, SECRET);
/** True if the server never answers: a handler that does not exist leaves the ack unanswered. */
const unanswered = (socket: ClientSocket, event: string, payload: unknown) =>
  socket.timeout(1000).emitWithAck(event, payload).then(() => false, () => true);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const FEED_EVENTS = ["admin:news", "admin:rumour", "admin:dividend"];

describe("realtime order flow", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    market = await createMarket([
      { name: "alice", cash: 1000, shares: 0 },
      { name: "bob", cash: 1000, shares: 10 },
    ]);
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes,
        entities: market.entities,
        companies: [],
        lastPrice: () => undefined,
        isTradingOpen: () => false,
        resting: () => [],
      }),
      bank: bankFor(market),
      calls: callsFor(market),
      halts: haltsFor(market),
      groups: groupsFor(market),
      market: { isOpen: false },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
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

  /** The first `portfolio:update` that matches: an earlier one (an order saved) may arrive first. */
  function portfolioWhere(socket: ClientSocket, matches: (portfolio: PortfolioSnapshot) => boolean): Promise<PortfolioSnapshot> {
    return new Promise((resolve) => {
      const onUpdate = (portfolio: PortfolioSnapshot) => {
        if (!matches(portfolio)) return;
        socket.off("portfolio:update", onUpdate);
        resolve(portfolio);
      };
      socket.on("portfolio:update", onUpdate);
    });
  }

  const portfolioWithCash = (socket: ClientSocket, cash: number) => portfolioWhere(socket, (portfolio) => portfolio.cash === cash);

  function send(socket: ClientSocket, event: string, payload: unknown): Promise<Ack> {
    return socket.timeout(10000).emitWithAck(event, payload);
  }

  function connect(auth: Record<string, unknown>): ClientSocket {
    const socket = ioClient(`http://localhost:${port}`, { auth, forceNew: true });
    sockets.push(socket);
    return socket;
  }

  /** Connects and returns the socket plus the snapshots a (re)connecting client resyncs from. */
  async function join(name: string) {
    const socket = connect({ token: tokenFor(market!.ids[name]!) });
    const received: unknown[] = [];
    socket.onAny((...event) => received.push(event));
    const [portfolio, openOrders, status] = await Promise.all([
      next<PortfolioSnapshot>(socket, "portfolio:update"),
      next<{ id: string }[]>(socket, "orders:open"),
      next<Status>(socket, "market:status"),
    ]);

    const book = next<BookSnapshot>(socket, "book:update");
    const trades = next<{ trades: { quantity: number; price: number }[] }>(socket, "trades:recent");
    socket.emit("stock:subscribe", market!.stockId);

    const snapshots = { portfolio, openOrders, status, book: await book, trades: await trades };
    return { socket, received, ...snapshots };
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
      error: "Malformed order request."
    });
    expect(logged).not.toHaveBeenCalled();

    // Refused at once: its write could never be saved.
    expect(await send(bob.socket, "order:submit", { ...order, stockId: "no-such-stock" })).toEqual({
      ok: false,
      error: "No such company."
    });
    expect(logged).not.toHaveBeenCalled();

    vi.spyOn(market!.orders, "submitOrder").mockRejectedValueOnce(new Error("bug"));
    expect(await send(bob.socket, "order:submit", { ...order, stockId: market!.stockId })).toEqual({
      ok: false,
      error: "Your order could not be placed. Try again."
    });
    expect(logged).toHaveBeenCalledTimes(1);

    // A cancel must not read as a failed placement, or the participant may place it again.
    vi.spyOn(market!.orders, "cancelOrder").mockRejectedValueOnce(new Error("database down"));
    const cancel = { stockId: market!.stockId, orderId: "any" };
    expect(await send(bob.socket, "order:cancel", cancel)).toEqual({
      ok: false,
      error: "Your order could not be cancelled. Try again."
    });
    expect(logged).toHaveBeenCalledTimes(2);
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

  it("refuses a connection without a valid token for a known entity", async () => {
    const alice = market!.ids.alice!;
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unknown = tokenFor("no-such-entity");

    for (const auth of [
      { entityId: alice, role: "participant" },
      { token: 7 },
      { token: tokenFor(alice, "another-secret") },
      { token: unknown },
    ]) {
      expect((await next<Error>(connect(auth), "connect_error")).message).toBe("unauthorized");
    }
    // Only the unknown entity is worth a log line, and the token never appears in it.
    expect(warned).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warned.mock.calls)).not.toContain(unknown);
    warned.mockRestore();
  });

  it("takes identity from the token, not from anything claimed beside it", async () => {
    const socket = connect({ token: tokenFor(market!.ids.bob!), entityId: market!.ids.alice });
    expect((await next<PortfolioSnapshot>(socket, "portfolio:update")).id).toBe(market!.ids.bob);
  });

  it("tells each client whether the market is open, on connect and on opening", async () => {
    const alice = await join("alice");
    expect(alice.status).toEqual({ tradingOpen: false });

    const opened = next<Status>(alice.socket, "market:status");
    broadcastMarketStatus(io!, true);

    expect(await opened).toEqual({ tradingOpen: true });
  });

  it("answers an order with the order alone", async () => {
    const stockId = market!.stockId;
    const bob = await join("bob");
    const offer = { stockId, side: "sell", type: "limit", price: 160, quantity: 1 };

    const placed = await send(bob.socket, "order:submit", offer);

    expect(placed).toEqual({ ok: true, order: expect.objectContaining({ price: 160, status: "open" }) });
    await send(bob.socket, "order:cancel", { stockId, orderId: placed.order!.id });
  });

  it("notices a dead connection within seconds", () => {
    expect(io!.engine).toMatchObject({ opts: { pingInterval: 5000, pingTimeout: 8000 } });
  });

  it("shows offers as price totals with no owner, and the shares still free to sell", async () => {
    const stockId = market!.stockId;
    const bob = await join("bob");
    const offer = { stockId, side: "sell", type: "limit", price: 150, quantity: 1 };
    const first = await send(bob.socket, "order:submit", offer);
    const offered = () =>
      market!.orders.openOrders(market!.ids.bob!).reduce((sum, order) => sum + order.quantity - order.filledQuantity, 0);
    // Wait for the update that reserves both offers: the first one's save can report on its own.
    const both = offered() + 1;
    const portfolio = portfolioWhere(bob.socket, (update) => update.holdings[stockId]! - update.availableHoldings[stockId]! === both);
    const second = await send(bob.socket, "order:submit", offer);
    const { holdings, availableHoldings } = await portfolio;
    const selling = offered();

    const alice = await join("alice");

    expect(alice.book.asks).toContainEqual({ price: 150, quantity: 2 });
    expect(JSON.stringify(alice.book)).not.toContain(market!.ids.bob);
    expect(availableHoldings[stockId]).toBe(holdings[stockId]! - selling);

    for (const ack of [first, second]) {
      await send(bob.socket, "order:cancel", { stockId, orderId: ack.order!.id });
    }
  });

  it("reports cash not committed to open orders", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const portfolio = next<PortfolioSnapshot>(alice.socket, "portfolio:update");
    const bid = await send(alice.socket, "order:submit", {
      stockId, side: "buy", type: "limit", price: 10, quantity: 2,
    });
    const { cash, availableCash } = await portfolio;

    expect(availableCash).toBe(cash - 20);

    // The placed order's own save can report after the cancel is sent, still showing the cash held.
    const after = portfolioWhere(alice.socket, (update) => update.availableCash === cash);
    await send(alice.socket, "order:cancel", { stockId, orderId: bid.order!.id });
    expect((await after).availableCash).toBe(cash);
  });

  it("never names the other side of a trade to either participant", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const bob = await join("bob");
    const terms = { stockId, type: "limit", price: 100, quantity: 1 };
    const offered = await send(bob.socket, "order:submit", { ...terms, side: "sell" });
    // Open orders are the last thing sent after a trade.
    const settled = [alice, bob].map(({ socket }) => next(socket, "orders:open"));
    const bought = await send(alice.socket, "order:submit", { ...terms, side: "buy" });
    await Promise.all(settled);

    for (const [client, ack, other] of [
      [alice, bought, "bob"],
      [bob, offered, "alice"],
    ] as const) {
      const seen = JSON.stringify([client.received, ack]);
      expect(seen).toContain("trade:executed");
      expect(seen).not.toContain(market!.ids[other]);
    }
  });

  it("marks a stock as saving for both sides of a trade, and says when it is saved", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const bob = await join("bob");
    const terms = { stockId, type: "limit", price: 100, quantity: 1 };
    await send(bob.socket, "order:submit", { ...terms, side: "sell" });
    await market!.orders.flush();

    const updates = [alice, bob].map(({ socket }) => {
      const seen: PortfolioSnapshot[] = [];
      socket.on("portfolio:update", (portfolio: PortfolioSnapshot) => seen.push(portfolio));
      return seen;
    });
    await send(alice.socket, "order:submit", { ...terms, side: "buy" });
    await market!.orders.flush();
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const seen of updates) {
      // The first ones may still be about bob's offer being saved.
      expect(seen.some((portfolio) => portfolio.saving[stockId]! > 0)).toBe(true);
      expect(seen.at(-1)!.saving).toEqual({});
    }
  });

  it("sends an order placed without any socket to every subscriber and both parties", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const bob = await join("bob");
    market!.orders.place(market!.order("bob", "sell", 1, 100));
    // Each socket gets the book after the resting order first, then the trade's.
    await Promise.all([alice, bob].map(({ socket }) => next(socket, "book:update")));

    const books = [alice, bob].map(({ socket }) => next<BookSnapshot>(socket, "book:update"));
    const trades = [alice, bob].map(({ socket }) => next<{ quantity: number }>(socket, "trade:executed"));
    // Alice pays 100 and bob receives it: both screens must end on the settled cash.
    const cashOf = (key: "alice" | "bob") => market!.entities.get(market!.ids[key]!).cash;
    const portfolios = [portfolioWithCash(alice.socket, cashOf("alice") - 100), portfolioWithCash(bob.socket, cashOf("bob") + 100)];
    const { trades: settled } = market!.orders.place(market!.order("alice", "buy", 1));

    expect(settled).toHaveLength(1);
    for (const book of await Promise.all(books)) expect(book).toEqual(market!.orders.snapshot(stockId));
    for (const trade of await Promise.all(trades)) expect(trade.quantity).toBe(1);
    const [alicePortfolio, bobPortfolio] = await Promise.all(portfolios);
    expect(alicePortfolio!.cash).toBe(market!.entities.get(market!.ids.alice!).cash);
    expect(bobPortfolio!.cash).toBe(market!.entities.get(market!.ids.bob!).cash);
  });

  it("sends a cancel made without any socket to the book and the owner", async () => {
    const stockId = market!.stockId;
    const alice = await join("alice");
    const resting = market!.orders.place(market!.order("alice", "buy", 1, 1.5)).order;
    await next(alice.socket, "orders:open");

    const book = next<BookSnapshot>(alice.socket, "book:update");
    const open = next<{ id: string }[]>(alice.socket, "orders:open");
    market!.orders.cancel(stockId, resting.id, market!.ids.alice!);

    expect((await book).bids.some((level) => level.price === 1.5)).toBe(false);
    expect((await open).some((order) => order.id === resting.id)).toBe(false);
  });

  it("ignores an unsubscribe that does not name a stock", async () => {
    const bob = await join("bob");
    // An object with no string form would throw if turned into a room name.
    bob.socket.emit("stock:unsubscribe", { toString: null, valueOf: null });

    expect(await send(bob.socket, "order:submit", null)).toMatchObject({ ok: false });
  });

  describe("admin sockets", () => {
    /** An organizer, with everything the server sends it recorded. */
    async function organizer() {
      const socket = connect({ token: adminToken() });
      const received: string[] = [];
      socket.onAny((event) => received.push(event));
      await next(socket, "market:status");
      return { socket, received };
    }

    it("gets the market status and the feed, and nothing of any trader's", async () => {
      const { socket, received } = await organizer();
      const stockId = market!.stockId;
      const alice = await join("alice");

      socket.emit("stock:subscribe", stockId);
      await send(alice.socket, "order:submit", { stockId, side: "buy", type: "limit", price: 90, quantity: 1 });
      await pause(500);

      expect(received).toEqual(["market:status", "feed:recent", "halts:recent"]);
    });

    it("cannot place an order", async () => {
      const { socket } = await organizer();
      const order = { stockId: market!.stockId, side: "buy", type: "limit", price: 91, quantity: 1 };
      const before = market!.orders.snapshot(market!.stockId);

      expect(await unanswered(socket, "order:submit", order)).toBe(true);
      expect(market!.orders.snapshot(market!.stockId)).toEqual(before);
    });

    it("is not available to a participant, who gets no answer and changes nothing", async () => {
      const bob = await join("bob");
      for (const event of FEED_EVENTS) {
        expect(await unanswered(bob.socket, event, { requestId: "r", headline: "h" })).toBe(true);
      }
      expect((bob.received as [string][]).map(([event]) => event)).not.toContain("feed:item");
    });

    it("is refused for a token with no entity unless it is an admin's", async () => {
      expect((await next<Error>(connect({ token: adminToken("participant") }), "connect_error")).message).toBe(
        "unauthorized",
      );
    });
  });
});

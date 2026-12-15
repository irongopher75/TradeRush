import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { FeedItem, HaltsSnapshot, HaltUpdate } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import type { HaltService } from "../../services/haltService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, breaksFor, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

const SECRET = "test-secret";

describe("halts over the socket", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let feed: FeedService;
  let halts: HaltService;
  const sockets: ClientSocket[] = [];
  const events: string[] = [];

  beforeAll(async () => {
    market = await createMarket([
      { name: "alice", cash: 1000, shares: 0 },
      { name: "bob", cash: 1000, shares: 10 },
    ]);
    const push = market.writes.push.bind(market.writes);
    vi.spyOn(market.writes, "push").mockImplementation((entry: Write, keys?: string[]) => {
      if ("feed" in entry) events.push(entry.feed.item.id);
      push(entry, keys);
    });
    feed = new FeedService({
      writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
      isTradingOpen: () => true, resting: () => [],
    });
    halts = haltsFor(market, feed);
    market.orders.onExecuted((result) => halts.recordTrades(result));
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed,
      bank: bankFor(market),
      calls: callsFor(market),
      halts,
      breaks: breaksFor(market, feed),
      market: { isOpen: true },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    halts.stop();
    vi.restoreAllMocks();
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: events } } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  /** Connected, with the halts it was sent on connect. */
  async function join(token: string) {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
    sockets.push(socket);
    const recent = await new Promise<HaltsSnapshot>((resolve) => socket.once("halts:recent", resolve));
    return { socket, recent };
  }
  const team = (name: string) => join(signToken({ entityId: market!.ids[name]!, role: "participant", teamName: "Test team" }, SECRET));
  const organizer = () => join(signToken({ role: "admin", teamName: "Org" }, SECRET));
  const within = <T>(socket: ClientSocket, event: string) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${event} within 1s`)), 1000);
      socket.once(event, (value: T) => {
        clearTimeout(timer);
        resolve(value);
      });
    });

  it("tells every screen of a halt at once, and a late joiner on connect", async () => {
    const stockId = market!.stockId;
    const [alice, bob] = [await team("alice"), await team("bob")];
    expect(alice.recent.halts).toEqual([]);
    const heard = [alice, bob].map(({ socket }) => Promise.all([within<HaltUpdate>(socket, "halt:update"), within<FeedItem>(socket, "feed:item")]));

    // Bob's sale to alice at 120 is 20% from the opening price.
    market!.orders.place(market!.order("bob", "sell", 1, 120));
    market!.orders.place(market!.order("alice", "buy", 1, 120));

    for (const [update, item] of await Promise.all(heard)) {
      expect(update).toEqual({ stockId, halt: { stockId, until: expect.any(Number), reason: "breaker" }, serverNow: expect.any(Number) });
      expect(item).toMatchObject({ type: "market", stockId });
    }
    const late = await team("alice");
    expect(late.recent.halts).toEqual([{ stockId, until: expect.any(Number), reason: "breaker" }]);
    expect((await organizer()).recent.halts).toHaveLength(1);
  });

  it("has no halts after a restart (a new service)", () => {
    expect(halts.snapshot().halts).toHaveLength(1);
    expect(haltsFor(market!, feed).snapshot().halts).toEqual([]);
  });
});

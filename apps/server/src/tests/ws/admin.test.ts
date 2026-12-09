import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { AdminResult, Company, FeedItem } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

const SECRET = "test-secret";
const PARTICIPANTS = 50;

const participantToken = (entityId: string) =>
  signToken({ entityId, role: "participant", teamName: "Test team" }, SECRET);
const adminToken = () => signToken({ role: "admin", teamName: "Org" }, SECRET);

describe("organizer feed over the live connection", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let feed: FeedService;
  const sockets: ClientSocket[] = [];
  const posted = new Set<string>();
  /** Saving waits for this while it is set. */
  let hold: Promise<void> | undefined;

  beforeAll(async () => {
    market = await createMarket(
      [
        { name: "alice", cash: 1000, shares: 0 },
        { name: "bob", cash: 1000, shares: 10 },
      ],
      () => true,
      async (write) => {
        await hold;
        return saveWrite.save(write);
      },
    );
    const company: Company = {
      id: market.stockId, symbol: "TEST", name: "Test stock", sector: "Test", risk: "low", profile: "Test", openingPrice: 100,
    };
    feed = new FeedService({
      writes: market.writes,
      entities: market.entities,
      companies: [company],
      lastPrice: (stockId) => market!.orders.recentTrades(stockId).at(-1)?.price,
      isTradingOpen: () => true,
    });
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      orders: market.orders,
      feed,
      market: { isOpen: true },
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
    hold = undefined;
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: [...posted] } } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  function next<T>(socket: ClientSocket, event: string): Promise<T> {
    return new Promise((resolve) => socket.once(event, resolve));
  }

  /** Connects and waits for the feed every connecting socket is sent. */
  async function connect(token: string): Promise<{ socket: ClientSocket; recent: FeedItem[]; received: string[] }> {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
    sockets.push(socket);
    const received: string[] = [];
    socket.onAny((event) => received.push(event));
    const recent = await next<FeedItem[]>(socket, "feed:recent");
    return { socket, recent, received };
  }

  async function send(socket: ClientSocket, event: string, payload: unknown): Promise<AdminResult> {
    const result: AdminResult = await socket.timeout(10_000).emitWithAck(event, payload);
    if (result.ok && "item" in result) posted.add(result.item.id);
    return result;
  }

  it("reaches 50 participants within a second, answering before the item is saved", async () => {
    const organizer = await connect(adminToken());
    const participants = await Promise.all(
      Array.from({ length: PARTICIPANTS }, (_, n) => connect(participantToken(market!.ids[n % 2 ? "bob" : "alice"]!))),
    );
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));

    for (const [event, type] of [["admin:news", "news"], ["admin:rumour", "rumour"]] as const) {
      const arrivals = participants.map(({ socket }) => next<FeedItem>(socket, "feed:item"));
      const sent = Date.now();
      const result = await send(organizer.socket, event, { requestId: randomUUID(), headline: ` A ${type} ` });
      const items = await Promise.all(arrivals);
      const elapsed = Date.now() - sent;

      expect(result).toEqual({ ok: true, item: expect.objectContaining({ type, headline: `A ${type}` }) });
      expect(elapsed).toBeLessThan(1000);
      expect(items.every((item) => item.id === (result as { item: FeedItem }).item.id)).toBe(true);
    }
    // Both answered while saving was held.
    expect(market!.writes.size).toBeGreaterThanOrEqual(2);
    release();
    hold = undefined;
    await market!.orders.flush();

    const ids = [...posted].slice(-2);
    expect(await prisma.eventLog.count({ where: { id: { in: ids } } })).toBe(2);
  });

  it("sends the latest items to a socket that connects afterwards, oldest first", async () => {
    const organizer = await connect(adminToken());
    const result = await send(organizer.socket, "admin:news", { requestId: randomUUID(), headline: "Late news" });

    const late = await connect(participantToken(market!.ids.alice!));

    expect(late.recent).toEqual(feed.recent());
    expect(late.recent.at(-1)).toEqual((result as { item: FeedItem }).item);
  });

  it("broadcasts a repeated request once, answering both with the same item", async () => {
    const organizer = await connect(adminToken());
    const watcher = await connect(participantToken(market!.ids.bob!));
    const payload = { requestId: randomUUID(), headline: "Once only" };

    const first = await send(organizer.socket, "admin:news", payload);
    const again = await send(organizer.socket, "admin:news", payload);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(again).toEqual(first);
    expect(watcher.received.filter((event) => event === "feed:item")).toHaveLength(1);
  });

  it("refuses a bad post with the reason, and anything unexpected with a plain retry message", async () => {
    const organizer = await connect(adminToken());
    const before = feed.recent();

    expect(await send(organizer.socket, "admin:news", null)).toEqual({ ok: false, error: "Malformed request." });
    expect(await send(organizer.socket, "admin:rumour", { requestId: "r", headline: "" })).toMatchObject({ ok: false });
    expect(await send(organizer.socket, "admin:news", { requestId: "r", headline: "h", stockId: "nope" })).toEqual({
      ok: false,
      error: "No such company.",
    });

    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(feed, "post").mockImplementationOnce(() => {
      throw new Error("bug");
    });
    expect(await send(organizer.socket, "admin:news", { requestId: "r", headline: "h" })).toEqual({
      ok: false,
      error: "The post could not be sent. Try again.",
    });
    expect(logged).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    expect(feed.recent()).toEqual(before);
  });

  it("is not available to a participant", async () => {
    const { socket } = await connect(participantToken(market!.ids.bob!));
    const before = feed.recent();
    const unanswered = await socket
      .timeout(1000)
      .emitWithAck("admin:news", { requestId: randomUUID(), headline: "h" })
      .then(() => false, () => true);

    expect(unanswered).toBe(true);
    expect(feed.recent()).toEqual(before);
  });
});

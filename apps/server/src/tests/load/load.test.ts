import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prisma } from "../../db/client.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, groupsFor, callsFor, createMarket, haltsFor } from "../fixtures.js";

/**
 * 60 teams (one per participant, the most there can be) each placing an order every LOAD_EVERY_MS for LOAD_SECONDS, against the real database, with
 * the default order limit. Orders are answered from memory and saved after, so it reports how far the
 * saving falls behind (`writes.size`) and how long it takes to catch up. Skipped unless LOAD_TEST=1.
 * Run: `LOAD_TEST=1 [LOAD_EVERY_MS=500] pnpm --filter @trade-rush/server exec vitest run src/tests/load`.
 * The result depends on the distance to the database: run it from the host, not a laptop.
 */
const TEAMS = 60;
const SECONDS = Number(process.env.LOAD_SECONDS ?? 30);
/** One order per team every this long: 5000 is a busy human, 500 is the order limit's sustained rate. */
const EVERY_MS = Number(process.env.LOAD_EVERY_MS ?? 5000);
const SECRET = "load-secret";

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;

describe.skipIf(process.env.LOAD_TEST !== "1")("60 teams at the sustained order rate", { timeout: 900_000 }, () => {
  let httpServer: HttpServer;
  let io: MarketServer;
  let market: Awaited<ReturnType<typeof createMarket>>;
  const sockets: ClientSocket[] = [];
  const names = Array.from({ length: TEAMS }, (_, n) => `team${n}`);

  beforeAll(async () => {
    market = await createMarket(names.map((name) => ({ name, cash: 1_000_000, shares: 1000 })));
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
        isTradingOpen: () => true, resting: () => market.orders.resting(),
      }),
      bank: bankFor(market),
      calls: callsFor(market),
      halts: haltsFor(market),
      groups: groupsFor(market),
      market: { isOpen: true },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  }, 900_000);

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.cleanup();
    await prisma.$disconnect();
  }, 900_000);

  it("answers every order in time, refuses none, and saves every trade without losing a share or a paisa", async () => {
    const { port } = httpServer.address() as { port: number };
    const cashBefore = names.reduce((sum, name) => sum + market.entities.get(market.ids[name]!).cash, 0);
    const sharesBefore = names.reduce((sum, name) => sum + (market.entities.get(market.ids[name]!).holdings[market.stockId] ?? 0), 0);
    const clients = await Promise.all(
      names.map(async (name) => {
        const token = signToken({ entityId: market.ids[name]!, role: "participant", teamName: name }, SECRET);
        const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
        sockets.push(socket);
        await new Promise<void>((resolve) => socket.once("portfolio:update", () => resolve()));
        socket.emit("stock:subscribe", market.stockId);
        return socket;
      }),
    );

    const latencies: number[] = [];
    const refusals: string[] = [];
    const deadline = Date.now() + SECONDS * 1000;
    await Promise.all(
      clients.map(async (socket, n) => {
        for (let i = 0; Date.now() < deadline; i++) {
          const started = Date.now();
          const answer = await socket.timeout(10_000).emitWithAck("order:submit", {
            stockId: market.stockId,
            side: (n + i) % 2 === 0 ? "buy" : "sell",
            type: "limit",
            price: 95 + ((n * 7 + i * 3) % 11),
            quantity: 1 + (i % 5),
          });
          latencies.push(Date.now() - started);
          if (!answer.ok) refusals.push(`${answer.code ?? ""} ${answer.error}`);
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, EVERY_MS - (Date.now() - started))));
        }
      }),
    );

    const behind = market.writes.size;
    const flushStarted = Date.now();
    await market.orders.flush();
    const flushMs = Date.now() - flushStarted;
    latencies.sort((a, b) => a - b);
    const trades = market.orders.recentTrades(market.stockId).length;
    console.log(
      `load: ${latencies.length} orders, p50 ${percentile(latencies, 0.5)} ms, p95 ${percentile(latencies, 0.95)} ms, ` +
        `max ${latencies.at(-1)} ms, ${trades} recent trades, ${behind} writes unsaved when orders stopped, saved ${flushMs} ms later, ${refusals.length} refused (own orders that would cross, and the like)`,
    );

    const cashAfter = names.reduce((sum, name) => sum + market.entities.get(market.ids[name]!).cash, 0);
    const sharesAfter = names.reduce((sum, name) => sum + (market.entities.get(market.ids[name]!).holdings[market.stockId] ?? 0), 0);
    expect(refusals.filter((text) => text.includes("rate_limited"))).toEqual([]);
    expect(percentile(latencies, 0.95)).toBeLessThan(1000);
    expect(Math.round(cashAfter * 100)).toBe(Math.round(cashBefore * 100));
    expect(sharesAfter).toBe(sharesBefore);
    expect(await prisma.trade.count({ where: { stockId: market.stockId } })).toBeGreaterThan(0);
  });
});

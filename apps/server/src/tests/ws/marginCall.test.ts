import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { MarginCallNotice, PortfolioSnapshot } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import type { MarginCallService } from "../../services/marginCallService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, groupsFor, haltsFor, createMarket, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

const SECRET = "test-secret";

describe("margin calls over the socket", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let calls: MarginCallService;
  const sockets: ClientSocket[] = [];
  const events: string[] = [];

  beforeAll(async () => {
    market = await createMarket([
      { name: "team", cash: 0, shares: 100 },
      { name: "x", cash: 100_000, shares: 0 },
      { name: "y", cash: 0, shares: 10 },
    ]);
    const push = market.writes.push.bind(market.writes);
    vi.spyOn(market.writes, "push").mockImplementation((entry: Write, keys?: string[]) => {
      if ("feed" in entry) events.push(entry.feed.item.id);
      push(entry, keys);
    });
    const team = market.ids.team!;
    market.entities.commit([{ ...market.entities.get(team), debt: 6000 }]);
    await prisma.entity.update({ where: { id: team }, data: { debt: 6000 } });
    calls = callsFor(market);
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
        isTradingOpen: () => true, resting: () => [],
      }),
      bank: bankFor(market),
      calls,
      halts: haltsFor(market),
      groups: groupsFor(market),
      market: { isOpen: true },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    vi.restoreAllMocks();
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: events } } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  /** Connected, with every margin:call it gets recorded, and the margin:recent it got on connect. */
  async function join(name: string) {
    const socket = ioClient(`http://localhost:${port}`, {
      auth: { token: signToken({ entityId: market!.ids[name]!, role: "participant", teamName: "Test team" }, SECRET) },
      forceNew: true,
    });
    sockets.push(socket);
    const notices: MarginCallNotice[] = [];
    socket.on("margin:call", (notice: MarginCallNotice) => notices.push(notice));
    const recent = await new Promise<MarginCallNotice[]>((resolve) => socket.once("margin:recent", resolve));
    return { socket, notices, recent };
  }

  it("tells the called team alone, exactly once, and again to a socket that connects later", async () => {
    const { orders, order, stockId } = market!;
    const team = await join("team");
    const other = await join("x");
    expect(team.recent).toEqual([]);
    orders.place(order("y", "sell", 1, 80));
    orders.place(order("x", "buy", 1, 80));
    orders.place(order("x", "buy", 100, 80));

    const portfolio = new Promise<PortfolioSnapshot>((resolve) => team.socket.on("portfolio:update", (p: PortfolioSnapshot) => {
      if (p.debt < 6000) resolve(p);
    }));
    const [notice] = calls.check();
    await portfolio;
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(team.notices).toEqual([{
      id: notice!.id,
      at: notice!.at,
      repaid: 3333.34,
      sold: [{ stockId, quantity: 42, amount: 3360 }],
      covered: [],
      ratioBefore: 8000 / 6000,
      ratioAfter: 4666.66 / 2666.66,
      finished: true,
    }]);
    expect(other.notices).toEqual([]);

    const later = await join("team");
    expect(later.recent).toEqual(team.notices);
    expect((await join("x")).recent).toEqual([]);
  });
});

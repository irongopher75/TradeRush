import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { BORROW_CLOSED, type PortfolioSnapshot } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { signToken, verifyToken } from "../../services/authService.js";
import type { BankService } from "../../services/bankService.js";
import { FeedService } from "../../services/feedService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, breaksFor, haltsFor, createMarket, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

const SECRET = "test-secret";

describe("loans over the socket", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let bank: BankService;
  const sockets: ClientSocket[] = [];
  /** Event rows the loans saved, deleted afterwards. */
  const events: string[] = [];

  beforeAll(async () => {
    market = await createMarket([{ name: "alice", cash: 1000, shares: 0 }]);
    const push = market.writes.push.bind(market.writes);
    vi.spyOn(market.writes, "push").mockImplementation((entry: Write, keys?: string[]) => {
      if ("feed" in entry) events.push(entry.feed.item.id);
      push(entry, keys);
    });
    bank = bankFor(market);
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
        isTradingOpen: () => true, resting: () => [],
      }),
      bank,
      calls: callsFor(market),
      halts: haltsFor(market),
      breaks: breaksFor(market),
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

  async function connect(token: string): Promise<ClientSocket> {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
    sockets.push(socket);
    await new Promise((resolve) => socket.once("market:status", resolve));
    return socket;
  }
  const team = () => connect(signToken({ entityId: market!.ids.alice!, role: "participant", teamName: "Test team" }, SECRET));
  const send = (socket: ClientSocket, event: string, payload: unknown) => socket.timeout(10000).emitWithAck(event, payload);
  const nextPortfolio = (socket: ClientSocket) =>
    new Promise<PortfolioSnapshot>((resolve) => socket.once("portfolio:update", resolve));

  it("borrows and repays exact amounts, sending the team its portfolio after each", async () => {
    const alice = await team();
    bank.setMarginOn(true);

    let portfolio = nextPortfolio(alice);
    expect(await send(alice, "loan:borrow", { requestId: "TEST-b1", amount: 2500.75 })).toEqual({ ok: true, amount: 2500.75 });
    expect(await portfolio).toMatchObject({ cash: 3500.75, debt: 2500.75 });

    portfolio = nextPortfolio(alice);
    expect(await send(alice, "loan:repay", { requestId: "TEST-p1", amount: 5000 })).toEqual({ ok: true, amount: 2500.75 });
    expect(await portfolio).toMatchObject({ cash: 1000, debt: 0 });

    await market!.orders.flush();
    const row = await prisma.entity.findUniqueOrThrow({ where: { id: market!.ids.alice! } });
    expect([row.cash.toNumber(), row.debt.toNumber()]).toEqual([1000, 0]);
  });

  it("refuses a loan with the switch off, and a malformed request", async () => {
    const alice = await team();
    bank.setMarginOn(false);

    expect(await send(alice, "loan:borrow", { requestId: "TEST-b2", amount: 100 })).toEqual({ ok: false, error: BORROW_CLOSED });
    expect(await send(alice, "loan:borrow", { requestId: "TEST-b3", amount: "100" })).toEqual({ ok: false, error: "Malformed request." });
    expect(await send(alice, "loan:repay", null)).toEqual({ ok: false, error: "Malformed request." });
    expect(await send(alice, "loan:borrow", { amount: 100 })).toEqual({ ok: false, error: "Malformed request." });
    expect(market!.entities.get(market!.ids.alice!)).toMatchObject({ cash: 1000, debt: 0 });
  });

  it("answers a resent request with the first result and applies it once", async () => {
    const alice = await team();
    bank.setMarginOn(true);
    const before = market!.entities.get(market!.ids.alice!);

    expect(await send(alice, "loan:borrow", { requestId: "TEST-again", amount: 300 })).toEqual({ ok: true, amount: 300 });
    expect(await send(alice, "loan:borrow", { requestId: "TEST-again", amount: 300 })).toEqual({ ok: true, amount: 300 });
    expect(market!.entities.get(market!.ids.alice!)).toMatchObject({ cash: before.cash + 300, debt: before.debt + 300 });

    expect(await send(alice, "loan:repay", { requestId: "TEST-again", amount: 300 })).toEqual({ ok: true, amount: 300 });
    expect(await send(alice, "loan:repay", { requestId: "TEST-again", amount: 300 })).toEqual({ ok: true, amount: 300 });
    expect(market!.entities.get(market!.ids.alice!)).toMatchObject({ cash: before.cash, debt: before.debt });
  });

  it("logs an internal failure and never tells the team to simply try again", async () => {
    const alice = await team();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(bank, "borrow").mockImplementationOnce(() => {
      throw new Error("boom");
    });

    expect(await send(alice, "loan:borrow", { requestId: "TEST-b4", amount: 100 })).toEqual({
      ok: false,
      error: "Your request could not be completed. Check your Bank card before trying again.",
    });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("does nothing for an organizer's socket", async () => {
    const organizer = await connect(signToken({ role: "admin", teamName: "Org" }, SECRET));
    bank.setMarginOn(true);
    const borrow = vi.spyOn(bank, "borrow");

    const answered = await organizer.timeout(1000).emitWithAck("loan:borrow", { requestId: "TEST-b5", amount: 100 }).then(() => true, () => false);

    expect(answered).toBe(false);
    expect(borrow).not.toHaveBeenCalled();
  });
});

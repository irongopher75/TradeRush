import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { MESSAGE_RATE_MAX, ORDER_RATE_MAX, RATE_LIMITED_MESSAGE } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, groupsFor, callsFor, createMarket, haltsFor, NETWORK_TIMEOUT_MS } from "../fixtures.js";

type Ack = { ok: boolean; error?: string; code?: string };

const SECRET = "test-secret";
const tokenFor = (entityId: string) => signToken({ entityId, role: "participant", teamName: "Test team" }, SECRET);

describe("rate limits and one connection per team", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let port: number;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    market = await createMarket([
      { name: "alice", cash: 100_000, shares: 0 },
      { name: "bob", cash: 100_000, shares: 0 },
      { name: "carol", cash: 100_000, shares: 0 },
      { name: "dave", cash: 100_000, shares: 0 },
      { name: "erin", cash: 100_000, shares: 0 },
    ]);
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
        isTradingOpen: () => true, resting: () => [],
      }),
      bank: bankFor(market),
      calls: callsFor(market),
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
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  async function join(name: string): Promise<ClientSocket> {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token: tokenFor(market!.ids[name]!) }, forceNew: true });
    sockets.push(socket);
    await new Promise<void>((resolve) => socket.once("portfolio:update", () => resolve()));
    return socket;
  }

  const bid = (socket: ClientSocket): Promise<Ack> =>
    socket.timeout(10000).emitWithAck("order:submit", { stockId: market!.stockId, side: "buy", type: "limit", price: 1, quantity: 1 });

  it("refuses an order over the limit with a distinct rate_limited answer, then allows it again", async () => {
    const alice = await join("alice");
    const answers: Ack[] = [];
    for (let i = 0; i < ORDER_RATE_MAX + 2; i++) answers.push(await bid(alice));

    expect(answers.slice(0, ORDER_RATE_MAX).every((answer) => answer.ok)).toBe(true);
    expect(answers.slice(ORDER_RATE_MAX)).toEqual([
      { ok: false, error: RATE_LIMITED_MESSAGE, code: "rate_limited" },
      { ok: false, error: RATE_LIMITED_MESSAGE, code: "rate_limited" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    expect((await bid(alice)).ok).toBe(true);
  });

  it("counts loans and group requests with the orders, so none of them can flood the server", async () => {
    const carol = await join("carol");
    const ask = (event: string, payload: object): Promise<Ack> => carol.timeout(10000).emitWithAck(event, payload);
    const answers = [
      await bid(carol),
      await ask("loan:borrow", { requestId: "l1", amount: 100 }),
      await ask("loan:repay", { requestId: "l2", amount: 100 }),
      await ask("group:invite", { teamName: "nobody" }),
      await ask("group:split", { requestId: "s1" }),
    ];
    expect(answers.some((answer) => answer.code === "rate_limited")).toBe(false);

    for (const event of ["loan:borrow", "loan:repay", "group:invite", "group:respond", "group:split", "order:submit"]) {
      expect(await ask(event, {})).toEqual({ ok: false, error: RATE_LIMITED_MESSAGE, code: "rate_limited" });
    }
    // Taking an order back is never held up by having placed it.
    expect((await ask("order:cancel", { stockId: market!.stockId, orderId: "none" })).code).toBeUndefined();
  });

  it("answers only so many messages of any kind, on however many connections, and replays nothing for the rest", async () => {
    let books = 0;
    const first = await join("dave");
    first.on("book:update", () => (books += 1));
    for (let i = 0; i < MESSAGE_RATE_MAX + 20; i += 1) first.emit("stock:subscribe", market!.stockId);
    const cancel = { stockId: market!.stockId, orderId: "none" };
    expect(await first.timeout(10000).emitWithAck("order:cancel", cancel)).toMatchObject({ code: "rate_limited" });
    expect(books).toBe(MESSAGE_RATE_MAX);

    const second = await join("dave");
    expect(await second.timeout(10000).emitWithAck("order:cancel", cancel)).toMatchObject({ code: "rate_limited" });
  });

  it("does not answer a subscription to a company that does not exist", async () => {
    const erin = await join("erin");
    const heard: string[] = [];
    erin.on("book:update", ({ stockId }: { stockId: string }) => heard.push(stockId));
    erin.emit("stock:subscribe", "no-such-company");
    erin.emit("stock:subscribe", market!.stockId);
    await erin.timeout(10000).emitWithAck("order:cancel", {});

    expect(heard).toEqual([market!.stockId]);
    expect([...io!.sockets.adapter.rooms.keys()].some((room) => room.includes("no-such-company"))).toBe(false);
  });

  it("counts per team, so another team is not held back", async () => {
    const bob = await join("bob");
    expect((await bid(bob)).ok).toBe(true);
  });

  it("closes the old connection when the same team logs in again, and leaves the new one working", async () => {
    const first = await join("bob");
    const replaced = new Promise<void>((resolve) => first.once("session:replaced", () => resolve()));
    const closed = new Promise<string>((resolve) => first.once("disconnect", resolve));
    const second = await join("bob");

    await replaced;
    expect(await closed).toBe("io server disconnect");
    expect(first.connected).toBe(false);
    expect(second.connected).toBe(true);
  });
});

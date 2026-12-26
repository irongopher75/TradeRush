import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { BORROW_CLOSED, type AdminResult, type Company, type DividendReceipt, type FeedItem, type HaltUpdate, type PortfolioSnapshot } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import * as feedRepo from "../../db/repositories/feedRepo.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { signToken, verifyToken } from "../../services/authService.js";
import type { BankService } from "../../services/bankService.js";
import { BotService } from "../../services/botService.js";
import { FeedService, REMEMBERED_REQUESTS } from "../../services/feedService.js";
import type { GroupService } from "../../services/groupService.js";
import type { HaltService } from "../../services/haltService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, groupsFor, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

const SECRET = "test-secret";
const PARTICIPANTS = 60;

const participantToken = (entityId: string) =>
  signToken({ entityId, role: "participant", teamName: "Test team" }, SECRET);
const adminToken = () => signToken({ role: "admin", teamName: "Org" }, SECRET);

describe("organizer feed over the live connection", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let feed: FeedService;
  let feedDeps: ConstructorParameters<typeof FeedService>[0];
  let bank: BankService;
  let halts: HaltService;
  let bots: BotService;
  let groups: GroupService;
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
      // As the server wires them: the bank's switch and risk, and the organizers' halts.
      {
        assertTradable: (stockId) => halts.assertTradable(stockId),
        shortPolicy: (entityId) => bank.shortPolicy(entityId),
        risk: (entity, resting) => bank.risk(entity, resting),
        buyRoom: () => null,
      },
    );
    // Every ledger row and feed item saved, whoever made it, is deleted afterwards.
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (entry, keys) => {
      if ("feed" in entry) posted.add(entry.feed.item.id);
      push(entry, keys);
    };
    const company: Company = {
      id: market.stockId, symbol: "TEST", name: "Test stock", sector: "Test", risk: "low", profile: "Test", openingPrice: 100,
    };
    feedDeps = {
      writes: market.writes,
      entities: market.entities,
      companies: [company],
      lastPrice: (stockId: string) => market!.orders.recentTrades(stockId).at(-1)?.price,
      isTradingOpen: () => true,
      resting: () => market!.orders.resting(),
    };
    feed = new FeedService(feedDeps);
    bank = bankFor(market);
    halts = haltsFor(market, feed);
    // Never created here: only the switch is exercised, with ids no real bot has.
    bots = new BotService({
      orders: market.orders, entities: market.entities, feed, companies: [company],
      priceOf: () => 100, writes: market.writes, requests: new RequestMemory(),
      ids: { momentum: `TEST-bot-momentum-${randomUUID()}`, contrarian: `TEST-bot-contrarian-${randomUUID()}` },
    });
    groups = groupsFor(market, feed);
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed,
      bank,
      calls: callsFor(market),
      halts,
      bots,
      groups,
      market: { isOpen: true },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    halts?.stop();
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
  async function connect(
    token: string,
    at = port,
  ): Promise<{ socket: ClientSocket; recent: FeedItem[]; received: string[] }> {
    const socket = ioClient(`http://localhost:${at}`, { auth: { token }, forceNew: true });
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

  it("reaches 60 participants within a second, answering before the item is saved", async () => {
    const organizer = await connect(adminToken());
    // One live connection per team, so each of the 60 is its own team (in memory only: nothing here saves them).
    const teams = Array.from({ length: PARTICIPANTS }, (_, n) => `fan-${n}-${randomUUID()}`);
    for (const id of teams) market!.entities.hydrate({ id, cash: 0, debt: 0, holdings: {}, averageCost: {} });
    const participants = await Promise.all(teams.map((id) => connect(participantToken(id))));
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
    const before = { feed: feed.recent(), bob: market!.entities.get(market!.ids.bob!) };
    for (const [event, payload] of [
      ["admin:news", { requestId: randomUUID(), headline: "h" }],
      ["admin:dividend", { requestId: randomUUID(), stockId: market!.stockId, perShare: 1 }],
    ] as const) {
      const unanswered = await socket.timeout(1000).emitWithAck(event, payload).then(() => false, () => true);
      expect(unanswered).toBe(true);
    }

    expect({ feed: feed.recent(), bob: market!.entities.get(market!.ids.bob!) }).toEqual(before);
  });

  describe("dividends", () => {
    const state = () => {
      const { orders, stockId, ids } = market!;
      return { book: orders.snapshot(stockId), trades: orders.recentTrades(stockId), alice: orders.portfolio(ids.alice!) };
    };

    it("credits the holder exactly, tells only them, and saves the cash with the feed row", async () => {
      const { stockId, ids } = market!;
      const organizer = await connect(adminToken());
      const holder = await connect(participantToken(ids.bob!));
      const other = await connect(participantToken(ids.alice!));
      const cashBefore = market!.entities.get(ids.bob!).cash;
      const before = state();
      other.received.length = 0;
      const receipt = next<DividendReceipt>(holder.socket, "dividend:received");
      const portfolio = next<PortfolioSnapshot>(holder.socket, "portfolio:update");
      const otherItem = next<FeedItem>(other.socket, "feed:item");

      const result = await send(organizer.socket, "admin:dividend", { requestId: randomUUID(), stockId, perShare: 2.5 });

      expect(result).toEqual({ ok: true, item: expect.objectContaining({ type: "dividend", stockId, perShare: 2.5 }) });
      const { item } = result as { item: FeedItem };
      expect(await receipt).toEqual({ itemId: item.id, stockId, amount: 25 });
      expect((await portfolio).cash).toBe(cashBefore + 25);
      expect(await otherItem).toEqual(item);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(other.received).toEqual(["feed:item"]);
      expect(state()).toEqual(before);

      await market!.orders.flush();
      expect((await prisma.entity.findUniqueOrThrow({ where: { id: ids.bob! } })).cash.toNumber()).toBe(cashBefore + 25);
      expect(await prisma.eventLog.count({ where: { id: item.id } })).toBe(1);
    });

    it("previews without paying or telling anyone", async () => {
      const { stockId, ids } = market!;
      const organizer = await connect(adminToken());
      const holder = await connect(participantToken(ids.bob!));
      const cashBefore = market!.entities.get(ids.bob!).cash;
      // feed:recent is the last thing a connecting socket is sent.
      holder.received.length = 0;

      const result = await send(organizer.socket, "admin:dividend", {
        requestId: randomUUID(), stockId, perShare: 1, preview: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(result).toEqual({ ok: true, preview: { holders: 1, shares: 10, total: 10, shorts: 0, charged: 0 } });
      expect(holder.received).toEqual([]);
      expect(market!.entities.get(ids.bob!).cash).toBe(cashBefore);
    });

    it("pays a repeated request once", async () => {
      const { stockId, ids } = market!;
      const organizer = await connect(adminToken());
      const holder = await connect(participantToken(ids.bob!));
      const cashBefore = market!.entities.get(ids.bob!).cash;
      const payload = { requestId: randomUUID(), stockId, perShare: 0.1 };

      const first = await send(organizer.socket, "admin:dividend", payload);
      const again = await send(organizer.socket, "admin:dividend", payload);
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(again).toEqual(first);
      expect(market!.entities.get(ids.bob!).cash).toBe(cashBefore + 1);
      expect(holder.received.filter((event) => event === "dividend:received")).toHaveLength(1);
    });

    it("answers a retry that reaches a restarted server with the first outcome, paying nothing", async () => {
      const { stockId, ids } = market!;
      const organizer = await connect(adminToken());
      const payload = { requestId: randomUUID(), stockId, perShare: 0.5 };
      const first = await send(organizer.socket, "admin:dividend", payload);
      await market!.orders.flush();
      const cashAfter = market!.entities.get(ids.bob!).cash;

      // A restart: a new feed loaded from the saved rows, behind a new socket server.
      const restarted = new FeedService(feedDeps);
      restarted.load(await feedRepo.findRecent(REMEMBERED_REQUESTS));
      const server = createServer();
      const io2 = createSocketServer(server, {
        orders: market!.orders, feed: restarted, bank: bankFor(market!), calls: callsFor(market!), halts: haltsFor(market!), groups: groupsFor(market!), market: { isOpen: true },
        verifyToken: (token) => verifyToken(token, SECRET), corsOrigin: "*",
      });
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const at = (server.address() as { port: number }).port;
      try {
        const organizer2 = await connect(adminToken(), at);
        const holder = await connect(participantToken(ids.bob!), at);
        holder.received.length = 0;

        const again = await send(organizer2.socket, "admin:dividend", payload);
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(again).toEqual(first);
        expect(restarted.dividend(payload)).toMatchObject({ credits: [{ entityId: ids.bob, amount: 5 }], fresh: false });
        expect(holder.received).toEqual([]);
        expect(market!.entities.get(ids.bob!).cash).toBe(cashAfter);
        expect(market!.writes.size).toBe(0);
      } finally {
        io2.close();
        server.close();
      }
    });

    it("refuses with the reason, and never invites a blind retry after an unexpected failure", async () => {
      const organizer = await connect(adminToken());
      const payload = { requestId: randomUUID(), stockId: market!.stockId, perShare: 100.01 };

      expect(await send(organizer.socket, "admin:dividend", payload)).toEqual({
        ok: false,
        error: "₹100.01 per share is more than the last price of ₹100.00.",
      });

      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(feed, "dividend").mockImplementationOnce(() => {
        throw new Error("bug");
      });
      expect(await send(organizer.socket, "admin:dividend", { ...payload, perShare: 1 })).toEqual({
        ok: false,
        error: "The dividend could not be confirmed. Check the feed before trying again.",
      });
      expect(logged).toHaveBeenCalledTimes(1);
      vi.restoreAllMocks();
    });
  });

  describe("margin, halts and interest", () => {
    const team = async (name: string) => connect(participantToken(market!.ids[name]!));
    const order = (socket: ClientSocket, side: string, quantity: number, price?: number) =>
      socket.timeout(10_000).emitWithAck("order:submit", { stockId: market!.stockId, side, type: price === undefined ? "market" : "limit", price, quantity });
    const loan = (socket: ClientSocket, event: string, amount: number) =>
      socket.timeout(10_000).emitWithAck(event, { requestId: randomUUID(), amount });
    /** The next portfolio this socket is sent that passes `test`. */
    const portfolioWhere = (socket: ClientSocket, test: (p: PortfolioSnapshot) => boolean) =>
      new Promise<PortfolioSnapshot>((resolve) => {
        const check = (p: PortfolioSnapshot) => {
          if (!test(p)) return;
          socket.off("portfolio:update", check);
          resolve(p);
        };
        socket.on("portfolio:update", check);
      });

    it("turns margin on for every team at once, so a short sale and a loan succeed", async () => {
      const organizer = await connect(adminToken());
      const alice = await team("alice");
      const told = portfolioWhere(alice.socket, (p) => p.risk.marginOn);

      expect(await send(organizer.socket, "admin:margin", { requestId: randomUUID(), on: true })).toEqual({ ok: true, done: "Margin trading is on." });
      expect((await told).risk).toMatchObject({ marginOn: true, ratio: null });

      // alice holds none: selling 2 is a short sale, filled by bob's buy.
      expect(await order(alice.socket, "sell", 2, 100)).toMatchObject({ ok: true });
      const bob = await team("bob");
      expect(await order(bob.socket, "buy", 2, 100)).toMatchObject({ ok: true });
      expect(await loan(alice.socket, "loan:borrow", 500)).toEqual({ ok: true, amount: 500 });
      expect(market!.entities.get(market!.ids.alice!)).toMatchObject({ debt: 500, holdings: { [market!.stockId]: -2 } });
    });

    it("turned off, refuses new loans and short sales while repaying and covering still work", async () => {
      const organizer = await connect(adminToken());
      const alice = await team("alice");
      const bob = await team("bob");
      const told = portfolioWhere(alice.socket, (p) => !p.risk.marginOn);

      expect(await send(organizer.socket, "admin:margin", { requestId: randomUUID(), on: false })).toEqual({ ok: true, done: "Margin trading is off." });
      await told;

      expect(await loan(alice.socket, "loan:borrow", 1)).toEqual({ ok: false, error: BORROW_CLOSED });
      expect(await order(alice.socket, "sell", 1, 100)).toEqual({ ok: false, error: "You cannot sell 1 share: you have 0 free." });
      expect(await loan(alice.socket, "loan:repay", 200)).toEqual({ ok: true, amount: 200 });
      expect(await order(bob.socket, "sell", 2, 100)).toMatchObject({ ok: true });
      expect(await order(alice.socket, "buy", 2)).toMatchObject({ ok: true });
      expect(market!.entities.get(market!.ids.alice!)).toMatchObject({ debt: 300, holdings: { [market!.stockId]: 0 } });
    });

    it("halts and resumes one company and all, each answered with what was done", async () => {
      const organizer = await connect(adminToken());
      const alice = await team("alice");
      const updates: HaltUpdate[] = [];
      alice.socket.on("halt:update", (update: HaltUpdate) => updates.push(update));
      const stockId = market!.stockId;
      const halt = (payload: object) => send(organizer.socket, "admin:halt", { requestId: randomUUID(), ...payload });

      expect(await halt({ action: "halt", stockId, minutes: 5 })).toEqual({ ok: true, done: "Halted TEST (Test stock) for 5 minutes." });
      expect(await order(alice.socket, "buy", 1, 1)).toEqual({ ok: false, error: "Trading in Test stock is halted. It resumes in 300 seconds." });
      expect(await halt({ action: "resume", stockId })).toEqual({ ok: true, done: "Resumed TEST (Test stock)." });
      expect(await halt({ action: "halt" })).toEqual({ ok: true, done: "Halted all companies until resumed." });
      expect(await order(alice.socket, "buy", 1, 1)).toEqual({
        ok: false, error: "Trading in Test stock is halted by the organizers until they resume it.",
      });
      expect(await halt({ action: "resume" })).toEqual({ ok: true, done: "Resumed all companies." });
      expect(await halt({ action: "halt", stockId, minutes: 0 })).toMatchObject({ ok: false, error: expect.stringContaining("minutes") });
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(updates.map((update) => update.halt?.reason ?? null)).toEqual(["manual", null, "manual", null]);
      expect(halts.snapshot().halts).toEqual([]);
    });

    it("previews interest without charging, then charges each debtor exactly once for a repeated request", async () => {
      const organizer = await connect(adminToken());
      const alice = await team("alice");
      const requestId = randomUUID();

      expect(await send(organizer.socket, "admin:interest", { requestId, preview: true })).toEqual({
        ok: true, interest: { debtors: 1, total: 6 },
      });
      expect(market!.entities.get(market!.ids.alice!).debt).toBe(300);

      const charged = portfolioWhere(alice.socket, (p) => p.debt === 306);
      const first = await send(organizer.socket, "admin:interest", { requestId });
      expect(first).toEqual({ ok: true, done: "Charged ₹6.00 interest (2%) to 1 team in debt." });
      await charged;
      expect(await send(organizer.socket, "admin:interest", { requestId })).toEqual(first);
      expect(market!.entities.get(market!.ids.alice!).debt).toBe(306);
    });

    it("turns the bots off and on, answering a repeated request once with the first answer", async () => {
      const organizer = await connect(adminToken());
      const off = { requestId: randomUUID(), on: false };

      expect(await send(organizer.socket, "admin:bots", off)).toEqual({ ok: true, done: "The market bots are off." });
      expect(bots.on).toBe(false);
      expect(await send(organizer.socket, "admin:bots", { requestId: randomUUID(), on: true })).toEqual({ ok: true, done: "The market bots are on." });
      expect(await send(organizer.socket, "admin:bots", off)).toEqual({ ok: true, done: "The market bots are off." });
      expect(bots.on).toBe(true);
      expect(await send(organizer.socket, "admin:bots", { requestId: randomUUID(), on: "no" })).toEqual({
        ok: false, error: "Say whether the market bots are on or off.",
      });
    });

    it("starts and ends a break, answering a repeat once and telling every screen through the feed", async () => {
      const organizer = await connect(adminToken());
      const { socket: bob } = await team("bob");
      const headlines: string[] = [];
      bob.on("feed:item", (item: FeedItem) => headlines.push(item.headline));
      const start = { requestId: randomUUID(), on: true };

      expect(await send(organizer.socket, "admin:break", start)).toEqual({ ok: true, done: "The market is on a break." });
      expect(await send(organizer.socket, "admin:break", start)).toEqual({ ok: true, done: "The market is on a break." });
      expect(groups.onBreak).toBe(true);
      expect(await send(organizer.socket, "admin:break", { requestId: randomUUID(), on: true })).toEqual({
        ok: false, error: "The market is already on a break.",
      });
      expect(await send(organizer.socket, "admin:break", { requestId: randomUUID(), on: false })).toEqual({ ok: true, done: "The break has ended." });
      expect(groups.onBreak).toBe(false);
      await vi.waitFor(() => expect(headlines).toHaveLength(2));
    });

    it("refuses an unexpected failure with a message that never invites a blind retry", async () => {
      const organizer = await connect(adminToken());
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      for (const [method, target] of [["setMargin", bank], ["interest", bank], ["halt", halts], ["setOn", bots]] as const) {
        vi.spyOn(target as unknown as Record<string, () => never>, method).mockImplementationOnce(() => {
          throw new Error("bug");
        });
      }

      expect(await send(organizer.socket, "admin:margin", { requestId: randomUUID(), on: true })).toEqual({
        ok: false, error: "The change could not be confirmed. Check the market before trying again.",
      });
      expect(await send(organizer.socket, "admin:interest", { requestId: randomUUID() })).toEqual({
        ok: false, error: "The interest could not be confirmed. Check debts before trying again.",
      });
      expect(await send(organizer.socket, "admin:halt", { requestId: randomUUID(), action: "halt" })).toEqual({
        ok: false, error: "The change could not be confirmed. Check the market before trying again.",
      });
      expect(await send(organizer.socket, "admin:bots", { requestId: randomUUID(), on: false })).toEqual({
        ok: false, error: "The change could not be confirmed. Check the market before trying again.",
      });
      expect(logged).toHaveBeenCalledTimes(4);
      vi.restoreAllMocks();
    });

    it("does nothing for a participant's token", async () => {
      const { socket } = await team("bob");
      const before = { on: bank.marginOn, onBreak: groups.onBreak, bots: bots.on, halts: halts.snapshot().halts, ledger: market!.entities.all() };
      for (const [event, payload] of [
        ["admin:margin", { requestId: randomUUID(), on: true }],
        ["admin:bots", { requestId: randomUUID(), on: false }],
        ["admin:halt", { requestId: randomUUID(), action: "halt" }],
        ["admin:interest", { requestId: randomUUID() }],
        ["admin:break", { requestId: randomUUID(), on: true }],
      ] as const) {
        expect(await socket.timeout(1000).emitWithAck(event, payload).then(() => false, () => true)).toBe(true);
      }
      expect({ on: bank.marginOn, onBreak: groups.onBreak, bots: bots.on, halts: halts.snapshot().halts, ledger: market!.entities.all() }).toEqual(before);
    });
  });
});

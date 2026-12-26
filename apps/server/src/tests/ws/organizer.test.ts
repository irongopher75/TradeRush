import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { ORGANIZER_STATE_MS, type AdminResult, type OrganizerState, type RoundState } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { broadcastMarketStatus } from "../../realtime/broadcast.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import type { GroupService } from "../../services/groupService.js";
import type { HaltService } from "../../services/haltService.js";
import { MarketService } from "../../services/marketService.js";
import { OrganizerStateService } from "../../services/organizerStateService.js";
import { roleRoom } from "../../ws/rooms.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, groupsFor, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

const SECRET = "test-secret";
const participantToken = (entityId: string) => signToken({ entityId, role: "participant", teamName: "Test team" }, SECRET);
const adminToken = () => signToken({ role: "admin", teamName: "Org" }, SECRET);
const ROUND: RoundState = { phase: "waiting", stepIndex: 0, step: null, next: null, remainingMs: 0, session: null, unlocked: [], interestDue: false, overrideAllowed: false };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Without the server's clock, which differs between any two snapshots. */
const facts = ({ halts: { halts }, ...rest }: OrganizerState) => ({ ...rest, halts });

describe("organizer console over the live connection", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let halts: HaltService;
  let groups: GroupService;
  let organizer: OrganizerStateService;
  // The saved open flag, in memory: tests never write MarketState.
  const flag = { open: false };
  const write = vi.fn(async () => {
    flag.open = true;
  });
  const switchboard = new MarketService(async () => flag.open, write);
  // As the server wires it: tell every screen, start the bots, refresh the console.
  const onOpen = vi.fn(() => {
    broadcastMarketStatus(io!, true);
    organizer.markDirty();
  });
  const sockets: ClientSocket[] = [];
  const posted = new Set<string>();

  beforeAll(async () => {
    market = await createMarket(
      [
        { name: "alice", cash: 100_000, shares: 0 },
        { name: "bob", cash: 1000, shares: 100 },
      ],
      () => switchboard.isOpen,
    );
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (entry, keys) => {
      if ("feed" in entry) posted.add(entry.feed.item.id);
      push(entry, keys);
    };
    const feed = new FeedService({
      writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
      isTradingOpen: () => switchboard.isOpen, resting: () => market!.orders.resting(),
    });
    const bank = bankFor(market);
    const calls = callsFor(market);
    halts = haltsFor(market, feed);
    groups = groupsFor(market, feed);
    groups.loadTeams([
      { entityId: market.ids.alice!, name: "Alice", teamCode: `TEST-a-${randomUUID()}` },
      { entityId: market.ids.bob!, name: "Bob", teamCode: `TEST-b-${randomUUID()}` },
    ]);
    const { entities, orders } = market;
    organizer = new OrganizerStateService({
      isOpen: () => switchboard.isOpen,
      onBreak: () => groups.onBreak,
      marginOn: () => bank.marginOn,
      botsOn: () => false,
      bots: () => [],
      registrationOpen: () => true,
      unsaved: () => 0,
      round: () => ROUND,
      result: () => null,
      halts: () => halts.snapshot(),
      roster: () => groups.roster(),
      ledger: (id) => entities.all().find((entity) => entity.id === id),
      priceOf: (stockId) => orders.recentTrades(stockId).at(-1)?.price ?? 100,
      inCall: (id) => calls.inCall(id),
      push: (state) => io!.to(roleRoom("admin")).emit("admin:state", state),
    });
    httpServer = createServer();
    io = createSocketServer(httpServer, { orderLimiter: noOrderLimit(),
      orders, feed, bank, calls, halts, groups, organizer,
      market: switchboard,
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    switchboard.watch(onOpen, 50);
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    organizer?.stop();
    halts?.stop();
    sockets.forEach((socket) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: [...posted] } } });
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  /** Connects, recording every event, and waits for the feed every connecting socket is sent. */
  async function connect(token: string) {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
    sockets.push(socket);
    const events: { event: string; args: unknown[]; at: number }[] = [];
    socket.onAny((event: string, ...args: unknown[]) => events.push({ event, args, at: Date.now() }));
    await new Promise((resolve) => socket.once("feed:recent", resolve));
    const states = () => events.filter(({ event }) => event === "admin:state").map(({ args }) => args[0] as OrganizerState);
    const count = (name: string) => events.filter(({ event }) => event === name).length;
    const pushedAt = () => events.filter(({ event }) => event === "admin:state").map(({ at }) => at);
    return { socket, states, count, pushedAt };
  }

  const open = (socket: ClientSocket, requestId = randomUUID()): Promise<AdminResult> =>
    socket.timeout(10_000).emitWithAck("admin:open", { requestId });

  it("sends the full state to an organizer on connect, and nothing of it to a participant", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));
    await pause(100);

    expect(admin.states()).toHaveLength(1);
    expect(facts(admin.states()[0]!)).toEqual(facts(organizer.snapshot()));
    expect(admin.states()[0]!.teams.map(({ name }) => name).sort()).toEqual(["Alice", "Bob"]);
    expect(team.count("admin:state")).toBe(0);
  });

  it("refuses admin:open from a participant, opening nothing", async () => {
    const team = await connect(participantToken(market!.ids.bob!));

    await expect(team.socket.timeout(500).emitWithAck("admin:open", { requestId: randomUUID() })).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(switchboard.isOpen).toBe(false);
  });

  it("opens from the console once: one announcement, registration closed, a second open is no error", async () => {
    const admin = await connect(adminToken());
    const team = await connect(participantToken(market!.ids.alice!));
    const requestId = randomUUID();

    expect(await open(admin.socket, requestId)).toEqual({ ok: true, done: "Market open. Registration closed." });
    // Saved before the answer, so registration (which reads the saved flag) is closed.
    expect(flag.open).toBe(true);
    expect(switchboard.isOpen).toBe(true);
    expect(await open(admin.socket, requestId)).toEqual({ ok: true, done: "Market open. Registration closed." });
    expect(await open(admin.socket)).toEqual({ ok: true, done: "The market is already open." });
    // Long enough for a poll and a console push.
    await pause(ORGANIZER_STATE_MS + 200);

    expect(write).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(team.count("market:status")).toBe(2); // On connect, then the opening.
    expect(admin.states().at(-1)!.tradingOpen).toBe(true);
    expect(team.count("admin:state")).toBe(0);
  });

  it("gives a reconnecting organizer the full current state", async () => {
    const first = await connect(adminToken());
    first.socket.disconnect();

    const again = await connect(adminToken());
    await pause(100);

    expect(facts(again.states()[0]!)).toEqual(facts(organizer.snapshot()));
    expect(again.states()[0]!.tradingOpen).toBe(true);
  });

  it("pushes at most once a second through a burst of trades, and never to a participant", async () => {
    await pause(ORGANIZER_STATE_MS);
    const admin = await connect(adminToken());
    const alice = await connect(participantToken(market!.ids.alice!));
    const bob = await connect(participantToken(market!.ids.bob!));
    const { stockId } = market!;
    const before = admin.states().length;

    for (let i = 0; i < 20; i += 1) {
      const ask = await bob.socket.timeout(10_000).emitWithAck("order:submit", { stockId, side: "sell", type: "limit", price: 100, quantity: 1 });
      expect(ask.ok).toBe(true);
      const bid = await alice.socket.timeout(10_000).emitWithAck("order:submit", { stockId, side: "buy", type: "limit", price: 100, quantity: 1 });
      expect(bid.ok).toBe(true);
    }
    await pause(ORGANIZER_STATE_MS + 200);

    // The first is the snapshot on connect; the pushes after it are spaced a second apart.
    const pushed = admin.pushedAt().slice(before);
    expect(pushed.length).toBeGreaterThanOrEqual(1);
    pushed.slice(1).forEach((at, n) => expect(at - pushed[n]!).toBeGreaterThanOrEqual(ORGANIZER_STATE_MS - 50));
    expect(facts(admin.states().at(-1)!)).toEqual(facts(organizer.snapshot()));
    expect(admin.states().at(-1)!.teams.find(({ name }) => name === "Bob")!.cash).toBe(1000 + 20 * 100);
    expect(alice.count("admin:state") + bob.count("admin:state")).toBe(0);
  });
});

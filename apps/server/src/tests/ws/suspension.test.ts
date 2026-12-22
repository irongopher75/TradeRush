import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { SUSPEND_WORD, SUSPENDED_MESSAGE } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import type { GroupService } from "../../services/groupService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { SuspensionService } from "../../services/suspensionService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, groupsFor, callsFor, createMarket, haltsFor, NETWORK_TIMEOUT_MS, noOrderLimit } from "../fixtures.js";

type Ack = { ok: boolean; error?: string; done?: string };

const SECRET = "test-secret";
const teamToken = (entityId: string, teamName: string) => signToken({ entityId, role: "participant", teamName }, SECRET);

describe("suspending a team over the socket", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let suspensions: SuspensionService;
  let groups: GroupService;
  let port: number;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    market = await createMarket([
      { name: "alice", cash: 100_000, shares: 0 },
      { name: "bob", cash: 100_000, shares: 0 },
    ]);
    groups = groupsFor(market, undefined, (id) => suspensions.isSuspended(id));
    groups.loadTeams([
      { entityId: market.ids.alice!, name: "Alice", teamCode: "alice" },
      { entityId: market.ids.bob!, name: "Bob", teamCode: "bob" },
    ]);
    suspensions = new SuspensionService({
      writes: market.writes,
      requests: new RequestMemory(),
      orders: market.orders,
      teams: () => groups.roster().teams,
      ledgerOf: (id) => groups.ledgerOf(id),
    });
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      orderLimiter: noOrderLimit(),
      orders: market.orders,
      feed: new FeedService({
        writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
        isTradingOpen: () => true, resting: () => [],
      }),
      bank: bankFor(market),
      calls: callsFor(market),
      halts: haltsFor(market),
      groups,
      suspensions,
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
    await market?.writes.flush();
    for (const entityId of Object.values(market?.ids ?? {})) {
      await prisma.eventLog.deleteMany({ where: { type: { in: ["suspend", "reinstate"] }, payload: { path: ["entityId"], equals: entityId } } });
    }
    await market?.cleanup();
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  const connect = (token: string): ClientSocket => {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true, reconnection: false });
    sockets.push(socket);
    return socket;
  };
  async function team(name: string, label: string): Promise<ClientSocket> {
    const socket = connect(teamToken(market!.ids[name]!, label));
    await new Promise<void>((resolve) => socket.once("portfolio:update", () => resolve()));
    return socket;
  }
  async function organizer(): Promise<ClientSocket> {
    const socket = connect(signToken({ role: "admin", teamName: "Org" }, SECRET));
    await new Promise<void>((resolve) => socket.once("feed:recent", () => resolve()));
    return socket;
  }
  const send = (socket: ClientSocket, event: string, payload: unknown): Promise<Ack> =>
    socket.timeout(10000).emitWithAck(event, payload);
  const bid = (socket: ClientSocket): Promise<Ack> =>
    send(socket, "order:submit", { stockId: market!.stockId, side: "buy", type: "limit", price: 1, quantity: 1 });

  it("cancels the team's open orders, tells it, closes its connection, and refuses it back with a reason", async () => {
    const org = await organizer();
    const alice = await team("alice", "Alice");
    expect((await bid(alice)).ok).toBe(true);
    expect(market!.orders.openOrders(market!.ids.alice!)).toHaveLength(1);
    const told = new Promise<void>((resolve) => alice.once("account:suspended", () => resolve()));
    const closed = new Promise<string>((resolve) => alice.once("disconnect", resolve));

    const answer = await send(org, "admin:suspend", { requestId: randomUUID(), teamName: "alice", word: SUSPEND_WORD });

    expect(answer).toEqual({ ok: true, done: "Alice is suspended." });
    await told;
    expect(await closed).toBe("io server disconnect");
    expect(market!.orders.openOrders(market!.ids.alice!)).toEqual([]);

    const back = connect(teamToken(market!.ids.alice!, "Alice"));
    const refusal = await new Promise<Error>((resolve) => back.once("connect_error", resolve));
    expect(refusal.message).toBe("suspended");
  });

  it("refuses a suspended team's order and loan even on a connection that was already open", async () => {
    const org = await organizer();
    const bob = await team("bob", "Bob");
    suspensions.suspend({ requestId: randomUUID(), teamName: "Bob", word: SUSPEND_WORD });

    expect(await bid(bob)).toEqual({ ok: false, error: SUSPENDED_MESSAGE });
    expect(await send(bob, "loan:borrow", { requestId: randomUUID(), amount: 100 })).toMatchObject({ ok: false, error: SUSPENDED_MESSAGE });
    expect(await send(bob, "order:cancel", { stockId: market!.stockId, orderId: randomUUID() })).toEqual({ ok: false, error: SUSPENDED_MESSAGE });

    expect(await send(org, "admin:reinstate", { requestId: randomUUID(), teamName: "Bob" })).toEqual({ ok: true, done: "Bob is reinstated." });
    expect((await bid(bob)).ok).toBe(true);
  });

  it("lets only an organizer suspend, and answers a refusal in words", async () => {
    const org = await organizer();
    const bob = await team("bob", "Bob");

    // A participant's request gets no answer at all, as with every other admin event.
    await expect(send(bob, "admin:suspend", { requestId: randomUUID(), teamName: "Alice", word: SUSPEND_WORD })).rejects.toThrow();
    expect(await send(org, "admin:suspend", { requestId: randomUUID(), teamName: "Nobody", word: SUSPEND_WORD })).toEqual({
      ok: false,
      error: "There is no team called “Nobody”.",
    });
    expect(await send(org, "admin:suspend", { requestId: randomUUID(), teamName: "Bob", word: "no" })).toMatchObject({ ok: false });
  });

  it("keeps a suspended team out of a merge, whether it is invited or had already invited", async () => {
    // Alice is still suspended from the first test.
    groups.applyBreak(true);
    const { alice, bob } = market!.ids as Record<"alice" | "bob", string>;
    const refused = "Alice is suspended and cannot join a group.";
    await expect(groups.invite(bob, "Alice")).rejects.toThrow(refused);

    suspensions.reinstate({ requestId: randomUUID(), teamName: "Alice" });
    await groups.invite(alice, "Bob");
    const invite = groups.state(bob).invites[0]!;
    suspensions.suspend({ requestId: randomUUID(), teamName: "Alice", word: SUSPEND_WORD });
    expect(() => groups.respond(bob, invite.id, true)).toThrow(refused);
    expect(groups.ledgerOf(bob)).toBe(bob);
    groups.applyBreak(false);
  });

  it("reinstating lets the team connect again", async () => {
    const org = await organizer();
    expect(await send(org, "admin:reinstate", { requestId: randomUUID(), teamName: "Alice" })).toEqual({ ok: true, done: "Alice is reinstated." });
    const alice = await team("alice", "Alice");
    expect(alice.connected).toBe(true);
  });
});

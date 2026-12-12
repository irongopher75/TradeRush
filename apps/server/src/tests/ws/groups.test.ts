import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { captainOnlyMessage, type GroupState, type Order, type PortfolioSnapshot } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import type { BankService } from "../../services/bankService.js";
import { signToken, verifyToken } from "../../services/authService.js";
import { FeedService } from "../../services/feedService.js";
import type { GroupService } from "../../services/groupService.js";
import { createSocketServer } from "../../ws/index.js";
import type { MarketServer } from "../../ws/types.js";
import { bankFor, callsFor, createMarket, groupsFor, haltsFor, NETWORK_TIMEOUT_MS } from "../fixtures.js";

const SECRET = "test-secret";
const TEAMS = { alpha: "Alpha", bravo: "Bravo", charlie: "Charlie" } as const;
type Key = keyof typeof TEAMS;

/** What a client heard, latest last, by event. */
interface Client {
  socket: ClientSocket;
  heard: Record<string, unknown[]>;
}

/**
 * Groups over real sockets. The shared database holds the fixture's TEST- stock and teams, the group
 * ledgers the merges create, and every feed, break, merge and split row: all deleted by id afterwards,
 * so no real boot replays one. The tests run in order and share the market.
 */
describe("groups over the socket", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let httpServer: HttpServer | undefined;
  let io: MarketServer | undefined;
  let port: number;
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let bank: BankService;
  let groups: GroupService;
  const clients: Client[] = [];
  const events = new Set<string>();
  const groupIds = new Set<string>();

  beforeAll(async () => {
    market = await createMarket(
      [
        { name: "alpha", cash: 1000, shares: 10 },
        { name: "bravo", cash: 1000, shares: 10 },
        { name: "charlie", cash: 1000, shares: 0 },
      ],
      () => true,
      undefined,
      {
        assertTradable: () => groups.assertTradable(),
        shortPolicy: (entityId) => bank.shortPolicy(entityId),
        risk: (entity, resting) => bank.risk(entity, resting),
        buyRoom: () => null,
      },
    );
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (entry, keys) => {
      if ("feed" in entry) events.add(entry.feed.item.id);
      if ("group" in entry) {
        events.add(entry.group.id);
        groupIds.add(entry.group.group.id);
      }
      push(entry, keys);
    };
    const feed = new FeedService({
      writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
      isTradingOpen: () => true, resting: () => market!.orders.resting(),
    });
    bank = bankFor(market);
    groups = groupsFor(market, feed);
    groups.loadTeams((Object.keys(TEAMS) as Key[]).map((key) => ({
      entityId: market!.ids[key]!, name: TEAMS[key], teamCode: TEAMS[key].toLowerCase(),
    })));
    httpServer = createServer();
    io = createSocketServer(httpServer, {
      orders: market.orders,
      feed,
      bank,
      calls: callsFor(market),
      halts: haltsFor(market, feed),
      groups,
      market: { isOpen: true },
      verifyToken: (token) => verifyToken(token, SECRET),
      corsOrigin: "*",
    });
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    port = (httpServer.address() as { port: number }).port;
  }, NETWORK_TIMEOUT_MS);

  afterAll(async () => {
    clients.forEach(({ socket }) => socket.disconnect());
    io?.close();
    httpServer?.close();
    await market?.writes.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: [...events] } } });
    await market?.cleanup();
    await prisma.position.deleteMany({ where: { entityId: { in: [...groupIds] } } });
    await prisma.entity.deleteMany({ where: { id: { in: [...groupIds] } } });
    await prisma.$disconnect();
  }, NETWORK_TIMEOUT_MS);

  async function connect(token: string): Promise<Client> {
    const socket = ioClient(`http://localhost:${port}`, { auth: { token }, forceNew: true });
    const client: Client = { socket, heard: {} };
    socket.onAny((event: string, value: unknown) => (client.heard[event] ??= []).push(value));
    clients.push(client);
    await new Promise((resolve) => socket.once("feed:recent", resolve));
    return client;
  }
  const team = (key: Key) =>
    connect(signToken({ entityId: market!.ids[key]!, role: "participant", teamName: TEAMS[key] }, SECRET));
  const organizer = () => connect(signToken({ role: "admin", teamName: "Org" }, SECRET));
  const send = (client: Client, event: string, payload: unknown) => client.socket.timeout(10_000).emitWithAck(event, payload);
  const latest = <T>(client: Client, event: string) => client.heard[event]?.at(-1) as T | undefined;
  const forget = (...all: Client[]) => all.forEach((client) => (client.heard = {}));
  const ids = () => market!.ids;
  const order = (price: number) => ({ stockId: market!.stockId, side: "buy", type: "limit", price, quantity: 1 });

  let org: Client;
  let alpha1: Client;
  let alpha2: Client;
  let bravo: Client;
  let charlie: Client;
  let groupId: string;

  async function breakOn(on: boolean) {
    expect(await send(org, "admin:break", { requestId: randomUUID(), on })).toMatchObject({ ok: true });
  }
  /** Bravo's open invitation, as its screen shows it. */
  const latestInvite = () => latest<GroupState>(bravo, "group:state")!.invites[0]!.id;

  it("sends each team its group state on connect, and every screen the new state when a break starts", async () => {
    org = await organizer();
    [alpha1, alpha2, bravo, charlie] = [await team("alpha"), await team("alpha"), await team("bravo"), await team("charlie")];
    expect(latest<GroupState>(alpha1, "group:state")).toEqual({ onBreak: false, captain: "Alpha", isCaptain: true, members: [], invites: [] });

    await breakOn(true);
    await vi.waitFor(() => {
      for (const client of [alpha1, alpha2, bravo, charlie]) expect(latest<GroupState>(client, "group:state")?.onBreak).toBe(true);
    });
  });

  it("invites over the socket; the invited side sees it, and a decline removes it", async () => {
    expect(await send(charlie, "group:invite", { teamName: "Alpha" })).toEqual({ ok: true, done: "You invited Alpha." });
    await vi.waitFor(() => expect(latest<GroupState>(alpha2, "group:state")?.invites).toEqual([{ id: expect.any(String), from: "Charlie", size: 2 }]));
    const { id } = latest<GroupState>(alpha1, "group:state")!.invites[0]!;

    expect(await send(alpha1, "group:respond", { inviteId: id, accept: false })).toEqual({ ok: true, done: "You declined Charlie's invitation." });
    await vi.waitFor(() => expect(latest<GroupState>(alpha2, "group:state")?.invites).toEqual([]));
    expect(await send(alpha1, "group:respond", { inviteId: id, accept: true })).toEqual({ ok: false, error: "This invitation is no longer open." });
    expect(await send(alpha1, "group:invite", null)).toEqual({ ok: false, error: "There is no team called “”." });
  });

  it("merges: every device of every member, connected before, moves to the group ledger and hears of it", async () => {
    expect(await send(alpha1, "group:invite", { teamName: "Bravo" })).toEqual({ ok: true, done: "You invited Bravo." });
    await vi.waitFor(() => expect(latest<GroupState>(bravo, "group:state")?.invites).toHaveLength(1));
    const inviteId = latestInvite();
    forget(alpha1, alpha2, bravo);

    expect(await send(bravo, "group:respond", { inviteId, accept: true })).toEqual({ ok: true, done: "Alpha and Bravo are now one group." });
    groupId = groups.ledgerOf(ids().alpha!);
    expect(groupId).not.toBe(ids().alpha);

    await vi.waitFor(() => {
      for (const client of [alpha1, alpha2, bravo]) {
        expect(latest<PortfolioSnapshot>(client, "portfolio:update")).toMatchObject({ id: groupId, cash: 2000, holdings: { [market!.stockId]: 20 } });
        expect(latest<Order[]>(client, "orders:open")).toEqual([]);
        expect(latest(client, "margin:recent")).toEqual([]);
        expect(latest<GroupState>(client, "group:state")?.members.map(({ name }) => name)).toEqual(["Alpha", "Bravo"]);
      }
    });
    expect(latest<GroupState>(bravo, "group:state")).toMatchObject({ captain: "Alpha", isCaptain: false });
    expect(latest<GroupState>(alpha2, "group:state")).toMatchObject({ captain: "Alpha", isCaptain: true });
    await breakOn(false);
  });

  it("refuses a member who is not the captain: orders, cancels, loans and repayments", async () => {
    bank.setMarginOn(true);
    const refused = { ok: false, error: captainOnlyMessage("Alpha") };
    expect(await send(bravo, "order:submit", order(50))).toEqual(refused);
    expect(await send(bravo, "order:cancel", { stockId: market!.stockId, orderId: randomUUID() })).toEqual(refused);
    expect(await send(bravo, "loan:borrow", { requestId: randomUUID(), amount: 100 })).toMatchObject(refused);
    expect(await send(bravo, "loan:repay", { requestId: randomUUID(), amount: 100 })).toMatchObject(refused);
    expect(market!.orders.openOrders(groupId)).toEqual([]);
    expect(market!.entities.get(groupId)).toMatchObject({ cash: 2000, debt: 0 });
  });

  it("lets the captain act on the group ledger from either device, and every member hears it", async () => {
    forget(alpha1, alpha2, bravo);
    const placed = (await send(alpha2, "order:submit", order(50))) as { ok: true; order: Order };
    expect(placed).toMatchObject({ ok: true, order: { entityId: groupId } });
    await vi.waitFor(() => {
      for (const client of [alpha1, alpha2, bravo]) expect(latest<Order[]>(client, "orders:open")?.map(({ id }) => id)).toEqual([placed.order.id]);
    });

    expect(await send(alpha1, "order:cancel", { stockId: market!.stockId, orderId: placed.order.id })).toMatchObject({ ok: true });
    expect(await send(alpha1, "loan:borrow", { requestId: randomUUID(), amount: 100 })).toEqual({ ok: true, amount: 100 });
    await vi.waitFor(() => {
      for (const client of [alpha1, alpha2, bravo]) {
        expect(latest<Order[]>(client, "orders:open")).toEqual([]);
        expect(latest<PortfolioSnapshot>(client, "portfolio:update")).toMatchObject({ id: groupId, debt: 100 });
      }
    });
    expect(await send(alpha2, "loan:repay", { requestId: randomUUID(), amount: 100 })).toEqual({ ok: true, amount: 100 });
    expect(market!.entities.get(ids().alpha!)).toMatchObject({ cash: 0, debt: 0 });
  });

  it("puts a device that connects after the merge in the group room", async () => {
    const late = await team("bravo");
    expect(latest<PortfolioSnapshot>(late, "portfolio:update")).toMatchObject({ id: groupId, cash: 2000 });
    expect(latest<GroupState>(late, "group:state")).toMatchObject({ captain: "Alpha", isCaptain: false });

    const placed = (await send(alpha1, "order:submit", order(40))) as { ok: true; order: Order };
    await vi.waitFor(() => expect(latest<Order[]>(late, "orders:open")?.map(({ id }) => id)).toEqual([placed.order.id]));
    expect(await send(late, "order:submit", order(40))).toEqual({ ok: false, error: captainOnlyMessage("Alpha") });
  });

  it("splits: everyone moves back to their own ledger, and a repeated request is answered once", async () => {
    await breakOn(true);
    forget(alpha1, alpha2, bravo);
    expect(await send(bravo, "group:split", { requestId: randomUUID() })).toEqual({ ok: false, error: "Only Alpha can merge or split for this group." });
    const request = { requestId: randomUUID() };
    expect(await send(alpha1, "group:split", request)).toEqual({ ok: true, done: "The group has split." });
    expect(await send(alpha1, "group:split", request)).toEqual({ ok: true, done: "The group has split." });

    await vi.waitFor(() => {
      for (const [client, key] of [[alpha1, "alpha"], [alpha2, "alpha"], [bravo, "bravo"]] as const) {
        expect(latest<PortfolioSnapshot>(client, "portfolio:update")).toMatchObject({ id: ids()[key], cash: 1000, holdings: { [market!.stockId]: 10 } });
        expect(latest<GroupState>(client, "group:state")).toMatchObject({ members: [], isCaptain: true });
      }
    });
    // The group's resting order was cancelled first; nothing reaches the emptied group room any more.
    expect(market!.orders.openOrders(groupId)).toEqual([]);
    expect(io!.sockets.adapter.rooms.get(`entity:${groupId}`)).toBeUndefined();
    expect(await send(alpha1, "group:split", { requestId: randomUUID() })).toEqual({ ok: false, error: "Your team is not in a group." });
  });

  it("lets only an organizer split a group by name", async () => {
    expect(await send(alpha1, "group:invite", { teamName: "Bravo" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(latest<GroupState>(bravo, "group:state")?.invites).toHaveLength(1));
    expect(await send(bravo, "group:respond", { inviteId: latestInvite(), accept: true })).toMatchObject({ ok: true });
    const second = groups.ledgerOf(ids().bravo!);
    expect(second).not.toBe(ids().bravo);

    expect(await bravo.socket.timeout(1000).emitWithAck("admin:split", { requestId: randomUUID(), teamName: "Bravo" }).then(() => true, () => false)).toBe(false);
    expect(groups.ledgerOf(ids().bravo!)).toBe(second);

    forget(alpha1, bravo);
    expect(await send(org, "admin:split", { requestId: randomUUID(), teamName: "Bravo" })).toEqual({ ok: true, done: "The group has split." });
    await vi.waitFor(() => {
      expect(latest<PortfolioSnapshot>(bravo, "portfolio:update")).toMatchObject({ id: ids().bravo, cash: 1000 });
      expect(latest<PortfolioSnapshot>(alpha1, "portfolio:update")).toMatchObject({ id: ids().alpha, cash: 1000 });
      expect(latest<GroupState>(bravo, "group:state")?.members).toEqual([]);
    });
    expect(await send(org, "admin:split", { requestId: randomUUID(), teamName: "Bravo" })).toEqual({ ok: false, error: "Bravo is not in a group." });

    await breakOn(false);
    expect(await send(bravo, "order:submit", order(30))).toMatchObject({ ok: true, order: { entityId: ids().bravo } });
  });
});

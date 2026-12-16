import { afterEach, describe, expect, it, vi } from "vitest";
import { LOAN_LIMIT, type FeedItem } from "@trade-rush/shared";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import type { Entity } from "../../domain/entities/entity.js";
import { FeedRejected } from "../../domain/market/news.js";
import { BankService } from "../../services/bankService.js";
import { EntityService } from "../../services/entityService.js";
import type { FeedService } from "../../services/feedService.js";
import { GroupService } from "../../services/groupService.js";
import { MarginCallService } from "../../services/marginCallService.js";
import { NO_MARGIN_RISK, OrderService } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";

vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

const TEAMS = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"] as const;
type Team = (typeof TEAMS)[number];
const id = (team: Team) => `id-${team}`;

let sequence = 0;
const order = (entityId: string, side: Order["side"], price: number, quantity = 1): Order => ({
  id: `o${(sequence += 1)}`, entityId, stockId: "s1", side, type: "limit", price, quantity, filledQuantity: 0, status: "open", createdAt: 0,
});

/** Seven teams; Alpha brings 3 times what Bravo does, the rest alike. Prices fixed at 100. */
async function setup() {
  const pushed: Write[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry) => void pushed.push(entry));
  const entities = new EntityService();
  const start: Record<Team, Partial<Entity>> = {
    Alpha: { cash: 30_000.01, holdings: { s1: 10 }, averageCost: { s1: 90 } },
    Bravo: { cash: 9_000, holdings: { s1: 10 }, averageCost: { s1: 110 } },
    Charlie: { cash: 10_000, holdings: { s1: -5 }, averageCost: { s1: 120 }, debt: 2_000 },
    Delta: { cash: 10_000 },
    Echo: { cash: 10_000 },
    Foxtrot: { cash: 10_000 },
    Golf: { cash: 10_000 },
  };
  for (const team of TEAMS) {
    entities.hydrate({ id: id(team), cash: 0, debt: 0, holdings: {}, averageCost: {}, ...start[team] });
  }
  const announced: FeedItem[] = [];
  const feed = {
    announce: vi.fn((headline: string) => {
      const item: FeedItem = { id: `item${announced.length + 1}`, type: "market", headline, postedAt: Date.now() };
      announced.push(item);
      return item;
    }),
  } as unknown as FeedService;
  const priceOf = () => 100;
  const orders: OrderService = new OrderService(entities, () => true, writes, {
    assertTradable: () => groups.assertTradable(),
    shortPolicy: (entityId) => bank.shortPolicy(entityId),
    risk: () => NO_MARGIN_RISK,
    buyRoom: () => null,
  });
  await orders.rehydrate("s1");
  const calls = new MarginCallService({ orders, entities, writes, priceOf });
  const called = new Set<string>();
  const groups: GroupService = new GroupService({
    feed, writes, requests: new RequestMemory(), isTradingOpen: () => true,
    entities, orders, priceOf, inCall: (entityId) => called.has(entityId) || calls.inCall(entityId),
  });
  groups.loadTeams(TEAMS.map((team) => ({ entityId: id(team), name: team, teamCode: team.toLowerCase() })));
  const bank: BankService = new BankService({
    entities, writes, priceOf, resting: () => orders.resting(), isBot: () => false, requests: new RequestMemory(),
    members: (entityId) => groups.memberCount(entityId),
  });
  return { pushed, entities, orders, groups, bank, calls, called, announced };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Totals across every ledger: cash and debt in paise, and each stock's shares. */
function totals(entities: EntityService) {
  const all = entities.all();
  const shares: Record<string, number> = {};
  for (const entity of all) {
    for (const [stockId, quantity] of Object.entries(entity.holdings)) shares[stockId] = (shares[stockId] ?? 0) + quantity;
  }
  return {
    cash: all.reduce((sum, e) => sum + Math.round(e.cash * 100), 0),
    debt: all.reduce((sum, e) => sum + Math.round(e.debt * 100), 0),
    shares,
  };
}

const startBreak = (groups: GroupService) => groups.setBreak({ requestId: `b${(sequence += 1)}`, on: true });

/** `from` invites `to` and `to`'s captain accepts. */
async function merge({ groups }: Setup, from: Team, to: Team, accepter: Team = to) {
  await groups.invite(id(from), to);
  const invite = groups.state(id(accepter)).invites.at(-1)!;
  return groups.respond(id(accepter), invite.id, true);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GroupService merge", () => {
  it("merges two teams into a new group ledger led by the inviter, moving everything after cancelling their open orders", async () => {
    const s = await setup();
    const { groups, entities, orders, pushed, announced } = s;
    const before = totals(entities);
    orders.place(order(id("Alpha"), "buy", 50, 2));
    orders.place(order(id("Bravo"), "sell", 200, 3));
    startBreak(groups);

    const invited = await groups.invite(id("Alpha"), "  bravo ");
    expect(invited.affected).toEqual([id("Bravo")]);
    expect(groups.state(id("Bravo")).invites).toEqual([{ id: expect.any(String), from: "Alpha", size: 2 }]);
    expect(groups.state(id("Alpha")).invites).toEqual([]);

    const pushedBefore = pushed.length;
    const merged = groups.respond(id("Bravo"), groups.state(id("Bravo")).invites[0]!.id, true);
    expect(merged.affected.sort()).toEqual([id("Alpha"), id("Bravo")]);
    expect(merged.item).toBe(announced.at(-1));

    const groupId = groups.ledgerOf(id("Alpha"));
    expect(groupId).not.toBe(id("Alpha"));
    expect(groups.ledgerOf(id("Bravo"))).toBe(groupId);
    expect(groups.ledgerOf(id("Charlie"))).toBe(id("Charlie"));
    expect(groups.canTrade(id("Alpha"))).toBe(true);
    expect(groups.canTrade(id("Bravo"))).toBe(false);
    expect(groups.canTrade(id("Charlie"))).toBe(true);
    expect(groups.memberCount(groupId)).toBe(2);
    expect(groups.memberCount(id("Charlie"))).toBe(1);

    expect(orders.resting()).toEqual([]);
    expect(entities.get(groupId)).toEqual({
      id: groupId, cash: 39_000.01, debt: 0, holdings: { s1: 20 }, averageCost: { s1: 100 },
    });
    expect(entities.get(id("Alpha"))).toMatchObject({ cash: 0, debt: 0, holdings: { s1: 0 } });
    expect(entities.get(id("Bravo"))).toMatchObject({ cash: 0, debt: 0, holdings: { s1: 0 } });
    expect(totals(entities)).toEqual(before);

    // Both cancels are queued before the one merge write.
    const after = pushed.slice(pushedBefore);
    expect(after.slice(0, 2).every((write) => "cancelled" in write)).toBe(true);
    const write = after.find((entry) => "group" in entry) as Extract<Write, { group: unknown }>;
    expect(write.group).toMatchObject({
      type: "merge",
      group: { id: groupId, cash: 39_000.01 },
      payload: { groupId, captain: id("Alpha"), members: [{ entityId: id("Alpha") }, { entityId: id("Bravo") }] },
    });
    expect(write.group.ledgers.map((l) => l.id).sort()).toEqual([id("Alpha"), id("Bravo")]);

    const state = groups.state(id("Bravo"));
    expect(state).toMatchObject({ onBreak: true, captain: "Alpha", isCaptain: false, invites: [] });
    expect(state.members.map((m) => m.name)).toEqual(["Alpha", "Bravo"]);
    // Alpha brought 31,000.01, Bravo 10,000.
    expect(state.members[0]!.share).toBeCloseTo(31_000.01 / 41_000.01, 10);
    expect(groups.state(id("Alpha")).isCaptain).toBe(true);
    expect(groups.state(id("Charlie"))).toEqual({ onBreak: true, captain: "Charlie", isCaptain: true, members: [], invites: [] });
  });

  it("refuses outside a break, a non-captain, an unknown team, a bot or organizer, its own group and a repeated invite", async () => {
    const s = await setup();
    const { groups, entities } = s;
    await expect(groups.invite(id("Alpha"), "Bravo")).rejects.toThrow(new OrderRejected("Teams can merge only during a market break."));
    startBreak(groups);
    await expect(groups.invite(id("Alpha"), "Nobody")).rejects.toThrow(new OrderRejected("There is no team called “Nobody”."));
    await expect(groups.invite(id("Alpha"), "Market bot (Momentum)")).rejects.toThrow(OrderRejected);
    await expect(groups.invite(id("Alpha"), "Alpha")).rejects.toThrow(new OrderRejected("Alpha is already in your group."));
    await merge(s, "Alpha", "Bravo");
    await expect(groups.invite(id("Bravo"), "Charlie")).rejects.toThrow(new OrderRejected("Only Alpha can merge or split for this group."));
    await expect(groups.invite(id("Alpha"), "Bravo")).rejects.toThrow(new OrderRejected("Bravo is already in your group."));
    await groups.invite(id("Alpha"), "Charlie");
    await expect(groups.invite(id("Alpha"), "charlie")).rejects.toThrow(new OrderRejected("You have already invited Charlie."));
    expect(entities.get(id("Charlie")).cash).toBe(10_000);
  });

  it("asks the team's captain when a member of a group is invited by name", async () => {
    const s = await setup();
    startBreak(s.groups);
    await merge(s, "Alpha", "Bravo");
    const { affected } = await s.groups.invite(id("Charlie"), "Bravo");
    expect(affected.sort()).toEqual([id("Alpha"), id("Bravo")]);
    expect(s.groups.state(id("Bravo")).invites).toEqual([{ id: expect.any(String), from: "Charlie", size: 3 }]);
    const inviteId = s.groups.state(id("Bravo")).invites[0]!.id;
    expect(() => s.groups.respond(id("Bravo"), inviteId, true)).toThrow(new OrderRejected("Only Alpha can merge or split for this group."));
    s.groups.respond(id("Alpha"), inviteId, true);
    expect(s.groups.state(id("Alpha")).captain).toBe("Charlie");
    expect(s.groups.memberCount(s.groups.ledgerOf(id("Bravo")))).toBe(3);
  });

  it("refuses a side in a margin call or worth nothing, at invite and again at accept", async () => {
    const s = await setup();
    const { groups, entities, called } = s;
    startBreak(groups);
    called.add(id("Bravo"));
    await expect(groups.invite(id("Alpha"), "Bravo")).rejects.toThrow(new OrderRejected("Bravo is in a margin call and cannot merge until it ends."));
    called.clear();
    await groups.invite(id("Alpha"), "Bravo");
    called.add(id("Alpha"));
    const inviteId = groups.state(id("Bravo")).invites[0]!.id;
    expect(() => groups.respond(id("Bravo"), inviteId, true)).toThrow(new OrderRejected("Alpha is in a margin call and cannot merge until it ends."));
    called.clear();

    entities.commit([{ ...entities.get(id("Delta")), debt: 10_000 }]);
    await expect(groups.invite(id("Alpha"), "Delta")).rejects.toThrow(new OrderRejected("Delta is worth nothing or less and cannot merge."));
    await groups.invite(id("Echo"), "Foxtrot");
    entities.commit([{ ...entities.get(id("Echo")), debt: 20_000 }]);
    const echoInvite = groups.state(id("Foxtrot")).invites[0]!.id;
    expect(() => groups.respond(id("Foxtrot"), echoInvite, true)).toThrow(new OrderRejected("Echo is worth nothing or less and cannot merge."));
    expect(groups.ledgerOf(id("Foxtrot"))).toBe(id("Foxtrot"));
  });

  it("refuses a 6th member at invite and again at accept", async () => {
    const s = await setup();
    const { groups } = s;
    startBreak(groups);
    await merge(s, "Alpha", "Bravo");
    await merge(s, "Alpha", "Charlie");
    await merge(s, "Alpha", "Delta");
    // Both would make 5; only the first accepted can.
    await groups.invite(id("Alpha"), "Echo");
    await groups.invite(id("Alpha"), "Foxtrot");
    groups.respond(id("Echo"), groups.state(id("Echo")).invites[0]!.id, true);
    expect(groups.memberCount(groups.ledgerOf(id("Alpha")))).toBe(5);
    const late = groups.state(id("Foxtrot")).invites[0]!.id;
    expect(() => groups.respond(id("Foxtrot"), late, true)).toThrow(new OrderRejected("A group can have at most 5 members; this would make 6."));
    expect(groups.ledgerOf(id("Foxtrot"))).toBe(id("Foxtrot"));
    await expect(groups.invite(id("Alpha"), "Golf")).rejects.toThrow(new OrderRejected("A group can have at most 5 members; this would make 6."));
    // A group of 5 cannot be invited by a team on its own either.
    await expect(groups.invite(id("Golf"), "Alpha")).rejects.toThrow(new OrderRejected("A group can have at most 5 members; this would make 6."));
  });

  it("lets a team accept only one of two invitations: the second is gone", async () => {
    const s = await setup();
    const { groups, entities } = s;
    startBreak(groups);
    await groups.invite(id("Alpha"), "Charlie");
    await groups.invite(id("Bravo"), "Charlie");
    const [fromAlpha, fromBravo] = groups.state(id("Charlie")).invites;
    const before = totals(entities);
    groups.respond(id("Charlie"), fromAlpha!.id, true);
    expect(groups.state(id("Charlie")).invites).toEqual([]);
    expect(() => groups.respond(id("Charlie"), fromBravo!.id, true)).toThrow(OrderRejected);
    expect(groups.ledgerOf(id("Charlie"))).toBe(groups.ledgerOf(id("Alpha")));
    expect(groups.ledgerOf(id("Bravo"))).toBe(id("Bravo"));
    expect(totals(entities)).toEqual(before);
  });

  it("forgets a declined invitation and every invitation when the break ends", async () => {
    const s = await setup();
    const { groups } = s;
    startBreak(groups);
    await groups.invite(id("Alpha"), "Bravo");
    const declined = groups.state(id("Bravo")).invites[0]!.id;
    expect(groups.respond(id("Bravo"), declined, false).done).toBe("You declined Alpha's invitation.");
    expect(() => groups.respond(id("Bravo"), declined, true)).toThrow(new OrderRejected("This invitation is no longer open."));

    await groups.invite(id("Alpha"), "Bravo");
    const pending = groups.state(id("Bravo")).invites[0]!.id;
    groups.setBreak({ requestId: "end", on: false });
    expect(groups.state(id("Bravo")).invites).toEqual([]);
    expect(() => groups.respond(id("Bravo"), pending, true)).toThrow(new OrderRejected("Teams can merge only during a market break."));
    startBreak(groups);
    expect(() => groups.respond(id("Bravo"), pending, true)).toThrow(new OrderRejected("This invitation is no longer open."));
  });

  it("merges a group again into a new ledger, recomputing shares from the group's value then", async () => {
    const s = await setup();
    const { groups, entities } = s;
    startBreak(groups);
    const before = totals(entities);
    await merge(s, "Alpha", "Bravo");
    const first = groups.ledgerOf(id("Alpha"));
    await merge(s, "Charlie", "Delta");
    await merge(s, "Alpha", "Charlie");
    const second = groups.ledgerOf(id("Alpha"));
    expect(second).not.toBe(first);
    expect(entities.get(first)).toMatchObject({ cash: 0, debt: 0, holdings: { s1: 0 } });
    expect([id("Bravo"), id("Charlie"), id("Delta")].map((m) => groups.ledgerOf(m))).toEqual([second, second, second]);
    expect(totals(entities)).toEqual(before);

    // Values: Alpha 31,000.01, Bravo 10,000, Charlie 10,000 - 500 - 2,000 = 7,500, Delta 10,000.
    const total = 31_000.01 + 10_000 + 7_500 + 10_000;
    const shares = groups.state(id("Delta")).members;
    expect(shares.map((m) => m.name)).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
    expect(shares.map((m) => m.share)).toEqual([31_000.01 / total, 10_000 / total, 7_500 / total, 10_000 / total].map((v) => expect.closeTo(v, 10)));
    expect(shares.reduce((sum, m) => sum + m.share, 0)).toBeCloseTo(1, 12);
    expect(groups.state(id("Charlie")).captain).toBe("Alpha");
  });

  it("multiplies loan and short limits by the group's members", async () => {
    const s = await setup();
    const { groups, bank, orders } = s;
    bank.setMargin({ requestId: "m", on: true });
    startBreak(groups);
    await merge(s, "Alpha", "Bravo");
    const groupId = groups.ledgerOf(id("Alpha"));
    const risk = bank.risk(s.entities.get(groupId), orders.resting());
    expect(risk.loanLimit).toBe(2 * LOAN_LIMIT);
    expect(bank.shortPolicy(groupId).limit).toBe(2 * bank.shortPolicy(id("Charlie")).limit!);
    expect(bank.borrow(groupId, { requestId: "l", amount: LOAN_LIMIT + 1 }).amount).toBe(LOAN_LIMIT + 1);
    expect(() => bank.borrow(id("Charlie"), { requestId: "l", amount: LOAN_LIMIT + 1 })).toThrow(OrderRejected);
  });

  it("runs a margin check scheduled before the merge against the group ledger, creating nothing", async () => {
    const s = await setup();
    const { groups, entities, calls } = s;
    startBreak(groups);
    const before = totals(entities);
    calls.schedule();
    await merge(s, "Alpha", "Bravo");
    await new Promise((resolve) => setImmediate(resolve));
    expect(totals(entities)).toEqual(before);
    expect(entities.all().every((e) => e.cash >= 0 && e.debt >= 0)).toBe(true);
  });
});

describe("GroupService split", () => {
  it("splits the whole group by the value each brought, conserving every total, members getting the group's average", async () => {
    const s = await setup();
    const { groups, entities, orders, pushed } = s;
    startBreak(groups);
    const before = totals(entities);
    await merge(s, "Alpha", "Bravo");
    const groupId = groups.ledgerOf(id("Alpha"));
    groups.setBreak({ requestId: "end", on: false });
    orders.place(order(groupId, "buy", 50, 1));
    startBreak(groups);

    const bravoShare = groups.state(id("Bravo")).members[1]!.share;
    expect(() => groups.split(id("Bravo"), "x")).toThrow(new OrderRejected("Only Alpha can merge or split for this group."));
    expect(() => groups.split(id("Charlie"), "x")).toThrow(new OrderRejected("Your team is not in a group."));
    const split = groups.split(id("Alpha"), "x");
    expect(split).toMatchObject({ fresh: true, done: "The group has split." });
    expect(split.affected.sort()).toEqual([id("Alpha"), id("Bravo")]);
    expect(orders.resting()).toEqual([]);
    expect(groups.ledgerOf(id("Bravo"))).toBe(id("Bravo"));
    expect(groups.canTrade(id("Bravo"))).toBe(true);
    expect(entities.get(groupId)).toMatchObject({ cash: 0, debt: 0, holdings: { s1: 0 } });
    expect(totals(entities)).toEqual(before);
    // Alpha's share is 31,000.01 / 41,000.01 of 39,000.01 cash and 20 shares; the remainder is Alpha's.
    expect(entities.get(id("Alpha"))).toMatchObject({ holdings: { s1: 16 }, averageCost: { s1: 100 } });
    expect(entities.get(id("Bravo"))).toMatchObject({ holdings: { s1: 4 }, averageCost: { s1: 100 } });
    expect(entities.get(id("Bravo")).cash).toBe(Math.floor(3_900_001 * bravoShare) / 100);

    const write = pushed.at(-1) as Extract<Write, { group: unknown }>;
    expect(write.group).toMatchObject({ type: "split", group: { id: groupId, cash: 0 }, payload: { groupId, captain: id("Alpha") } });
    expect(groups.split(id("Alpha"), "x")).toMatchObject({ fresh: false, done: "The group has split." });
    expect(() => groups.split(id("Alpha"), "y")).toThrow(new OrderRejected("Your team is not in a group."));
  });

  it("lets an organizer split a group by any member's name, once per request id", async () => {
    const s = await setup();
    const { groups } = s;
    startBreak(groups);
    await merge(s, "Alpha", "Bravo");
    await expect(groups.splitByName({ requestId: "r", teamName: "Charlie" })).rejects.toThrow(new FeedRejected("Charlie is not in a group."));
    await expect(groups.splitByName({ requestId: "r", teamName: "Nobody" })).rejects.toThrow(FeedRejected);
    const split = await groups.splitByName({ requestId: "r", teamName: "bravo" });
    expect(split).toMatchObject({ fresh: true, done: "The group has split." });
    expect(groups.ledgerOf(id("Alpha"))).toBe(id("Alpha"));
    expect(await groups.splitByName({ requestId: "r", teamName: "bravo" })).toMatchObject({ fresh: false });
    // Members may merge again in the same break.
    await merge(s, "Bravo", "Alpha");
    expect(groups.state(id("Alpha")).captain).toBe("Bravo");
  });

  it("splits only during a break", async () => {
    const s = await setup();
    startBreak(s.groups);
    await merge(s, "Alpha", "Bravo");
    s.groups.setBreak({ requestId: "end", on: false });
    expect(() => s.groups.split(id("Alpha"), "x")).toThrow(new OrderRejected("Teams can split only during a market break."));
    await expect(s.groups.splitByName({ requestId: "r", teamName: "Alpha" })).rejects.toThrow(new FeedRejected("Teams can split only during a market break."));
  });
});

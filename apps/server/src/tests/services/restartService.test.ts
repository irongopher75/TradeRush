import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import * as groupRepo from "../../db/repositories/groupRepo.js";
import * as restartRepo from "../../db/repositories/restartRepo.js";
import * as tradeRepo from "../../db/repositories/tradeRepo.js";
import type { GroupService } from "../../services/groupService.js";
import { RestartService } from "../../services/restartService.js";
import { createMarket, groupsFor, NETWORK_TIMEOUT_MS } from "../fixtures.js";

type Market = Awaited<ReturnType<typeof createMarket>>;

const later = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("RestartService", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Market | undefined;
  /** Every EventLog row the market's writes make, and the group ledgers formed, to delete afterwards. */
  const rows: string[] = [];
  const formed: string[] = [];

  const open = async () => {
    market = await createMarket([
      { name: "alpha", cash: 1000, shares: 10 },
      { name: "bravo", cash: 1000, shares: 10 },
      { name: "carol", cash: 1000, shares: 0 },
    ]);
    const push = market.writes.push.bind(market.writes);
    market.writes.push = (write, keys) => {
      if ("feed" in write) rows.push(write.feed.item.id);
      if ("group" in write) rows.push(write.group.id);
      if ("restart" in write) rows.push(write.restart.id);
      push(write, keys);
    };
  };

  function service({
    groups = groupsFor(market!),
    suspended = (() => false) as (id: string) => boolean,
  } = {}) {
    const forget = vi.fn();
    const changed = vi.fn();
    const restarts = new RestartService({
      entities: market!.entities,
      orders: market!.orders,
      groups,
      writes: market!.writes,
      stockIds: [market!.stockId],
      isSuspended: suspended,
      forget,
      changed,
    });
    return { restarts, forget, changed };
  }

  /** This file's saved starting points and restarts, as a server starting again reads them. */
  const history = async () => (await restartRepo.findHistory()).filter((row) => rows.includes(row.id));
  const prices = async () => (await tradeRepo.findRecent(market!.stockId, 50)).map((trade) => trade.price);
  const inMemory = () => market!.orders.recentTrades(market!.stockId).map((trade) => trade.price);
  const holding = (name: string) => market!.entities.get(market!.ids[name]!).holdings[market!.stockId] ?? 0;
  const money = () => ["alpha", "bravo", "carol"].map((name) => [market!.entities.get(market!.ids[name]!).cash, holding(name)]);
  function trade(buyer: string, price: number) {
    market!.orders.place(market!.order("bravo", "sell", 1, price));
    market!.orders.place(market!.order(buyer, "buy", 1, price));
  }

  afterEach(async () => {
    if (!market) return;
    await market.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: rows.splice(0) } } });
    await prisma.position.deleteMany({ where: { entityId: { in: formed } } });
    await market.cleanup();
    await prisma.entity.deleteMany({ where: { id: { in: formed.splice(0) } } });
    market = undefined;
  }, NETWORK_TIMEOUT_MS);
  afterAll(() => prisma.$disconnect());

  it("puts money, shares, open orders and prices back, in memory and in the database", async () => {
    await open();
    const { restarts, forget, changed } = service();
    trade("alpha", 90);
    restarts.capture(1);
    const before = money();
    await later();
    trade("carol", 120);
    market!.orders.place(market!.order("alpha", "buy", 1, 50));

    restarts.restore(1);

    // In memory at once, before anything is saved.
    expect([money(), inMemory(), market!.orders.resting(), forget.mock.calls.length]).toEqual([before, [90], [], 1]);
    expect([restarts.epoch, changed.mock.calls.length]).toEqual([0, 0]);
    await restarts.settled();
    expect([restarts.epoch, changed.mock.calls]).toEqual([1, [[1]]]);
    expect(await prices()).toEqual([90]);
    const saved = await entityRepo.loadAll();
    const stored = ["alpha", "bravo", "carol"].map((name) => {
      const entity = saved.find(({ id }) => id === market!.ids[name])!;
      return [entity.cash, entity.holdings[market!.stockId] ?? 0];
    });
    expect(stored).toEqual(before);

    // Trading afterwards is kept: only the undone stretch is hidden.
    await later();
    trade("alpha", 95);
    await market!.orders.flush();
    expect(await prices()).toEqual([90, 95]);
  });

  it("keeps the first starting point of a session, and a server started again still has it", async () => {
    await open();
    const first = service().restarts;
    first.capture(1);
    const before = money();
    await later();
    trade("alpha", 120);
    // Reached again after going back into a break: the starting point does not move.
    first.capture(1);
    first.capture(2);
    await market!.orders.flush();

    const again = service();
    again.restarts.load(await history());
    again.restarts.restore(1);
    await again.restarts.settled();

    expect([money(), inMemory()]).toEqual([before, []]);
    // Session 2 began in the time now undone.
    expect(() => again.restarts.restore(2)).toThrow("Session 2 has not started yet.");

    const third = service().restarts;
    third.load(await history());
    expect(third.epoch).toBe(1);
    expect(() => third.restore(2)).toThrow("Session 2 has not started yet.");
  });

  it("takes a later session's starting point again once trading has gone back before it", async () => {
    await open();
    const { restarts } = service();
    restarts.capture(1);
    restarts.capture(2);
    restarts.forgetAfter(1);
    await later();
    trade("alpha", 120);
    await market!.orders.flush();

    const rebooted = service().restarts;
    rebooted.load(await history());
    expect(() => rebooted.restore(2)).toThrow("Session 2 has not started yet.");

    restarts.capture(2);
    const entered = money();
    await later();
    trade("alpha", 130);
    restarts.restore(2);
    await restarts.settled();
    expect([money(), inMemory()]).toEqual([entered, [120]]);
  });

  it("dissolves a group formed since, and will not regroup a suspended team", async () => {
    await open();
    const groups: GroupService = groupsFor(market!);
    const [alpha, bravo] = [market!.ids.alpha!, market!.ids.bravo!];
    groups.loadTeams([
      { entityId: alpha, name: "Alpha", teamCode: "alpha" },
      { entityId: bravo, name: "Bravo", teamCode: "bravo" },
    ]);
    const { restarts } = service({ groups });
    restarts.capture(1);
    const before = money();
    await later();
    groups.setBreak({ requestId: "restart-break", on: true });
    await groups.invite(alpha, "Bravo");
    groups.respond(bravo, groups.state(bravo).invites[0]!.id, true);
    const group = groups.ledgerOf(alpha);
    formed.push(group);
    const merged = service({ groups, suspended: (id) => id === bravo }).restarts;
    merged.capture(2);

    restarts.restore(1);
    await restarts.settled();

    expect([groups.ledgerOf(alpha), groups.ledgerOf(bravo), groups.snapshot()]).toEqual([alpha, bravo, []]);
    expect(market!.entities.get(group)).toMatchObject({ cash: 0, debt: 0, holdings: { [market!.stockId]: 0 } });
    expect(money()).toEqual(before);
    expect(() => merged.restore(2)).toThrow("Reinstate Bravo first: it was in a group then.");

    // A server started again rebuilds the same membership from the rows.
    const restarted = groupsFor(market!);
    const events = (await groupRepo.findGroupEvents()).filter((event) => rows.includes(event.id));
    expect(events.map((event) => event.type)).toEqual(["merge", "restart"]);
    restarted.replay(events);
    expect(restarted.snapshot()).toEqual([]);
  });

  it("changes nothing without a starting point", async () => {
    await open();
    const { restarts, changed } = service();
    expect(() => restarts.restore(0)).toThrow("There is no opening position to go back to.");
    expect(() => restarts.restore(3)).toThrow("Session 3 has not started yet.");
    expect([changed.mock.calls.length, restarts.epoch]).toEqual([0, 0]);
  });
});

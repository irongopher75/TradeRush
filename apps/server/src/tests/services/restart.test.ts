import { afterEach, describe, expect, it } from "vitest";
import { CALL_TARGET_RATIO } from "../../config/constants.js";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import * as feedRepo from "../../db/repositories/feedRepo.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { isCalled, marginRatio } from "../../domain/bank/margin.js";
import { BankService } from "../../services/bankService.js";
import { EntityService } from "../../services/entityService.js";
import { FeedService } from "../../services/feedService.js";
import { MarginCallService } from "../../services/marginCallService.js";
import { NO_MARGIN_RISK, OrderService, type OrderRules } from "../../services/orderService.js";
import { REMEMBERED_REQUESTS, RequestMemory } from "../../services/requestMemory.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

type Market = Awaited<ReturnType<typeof createMarket>>;

/**
 * The shared database: only the fixture's TEST- stock and its entities, plus the EventLog rows this
 * test's writes add (deleted by id). The margin switch row is never saved: the server reads the
 * newest one at boot, whoever wrote it, so a test row could switch margin trading for the live event.
 */
describe("state after a restart", { timeout: NETWORK_TIMEOUT_MS * 2 }, () => {
  let market: Market | undefined;
  const events: string[] = [];

  afterEach(async () => {
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: events.splice(0) } } });
    await market?.cleanup();
    market = undefined;
  }, NETWORK_TIMEOUT_MS);

  /** Every row the test's entities and stock have, minus the timestamp a cancel's update renews. */
  async function rows(m: Market) {
    const ids = Object.values(m.ids);
    const where = { stockId: m.stockId };
    return {
      entities: await prisma.entity.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } }),
      positions: await prisma.position.findMany({ where, orderBy: { entityId: "asc" } }),
      orders: (await prisma.order.findMany({ where, orderBy: { id: "asc" } })).map(({ updatedAt: _, ...order }) => order),
      trades: await prisma.trade.findMany({ where, orderBy: { seq: "asc" } }),
      events: await prisma.eventLog.findMany({ where: { id: { in: [...events] } }, orderBy: { id: "asc" } }),
    };
  }

  it("cash, debt, shorts, average prices, the book and the margin switch come back as they were; replaying every write changes no row", async () => {
    const recorded: saveWrite.Write[] = [];
    const switches: saveWrite.Write[] = [];
    const ref: { bank?: BankService } = {};
    const priceOf = (stockId: string) => market!.orders.recentTrades(stockId).at(-1)?.price ?? 100;
    const rules: OrderRules = {
      assertTradable: () => undefined,
      shortPolicy: (id) => ref.bank?.shortPolicy(id) ?? { enabled: false, priceOf },
      risk: () => NO_MARGIN_RISK,
      buyRoom: () => null,
    };
    const write = (entry: saveWrite.Write): Promise<void> => {
      if ("feed" in entry && entry.feed.item.type === "margin_switch") {
        switches.push(entry);
        return Promise.resolve();
      }
      if ("feed" in entry) events.push(entry.feed.item.id);
      recorded.push(entry);
      return saveWrite.save(entry);
    };
    market = await createMarket(
      [{ name: "team", cash: 10_000, shares: 100 }, { name: "x", cash: 1_000_000, shares: 0 }, { name: "y", cash: 0, shares: 200 }],
      undefined, write, rules,
    );
    const m = market;
    const team = m.ids.team!;
    const bank = new BankService({
      entities: m.entities, writes: m.writes, priceOf, resting: () => m.orders.resting(), isBot: () => false, requests: new RequestMemory(),
    });
    ref.bank = bank;
    const calls = new MarginCallService({ orders: m.orders, entities: m.entities, writes: m.writes, priceOf });
    const feed = new FeedService({
      writes: m.writes, entities: m.entities, lastPrice: (s) => m.orders.recentTrades(s).at(-1)?.price, isTradingOpen: () => true,
      resting: () => m.orders.resting(),
      companies: [{ id: m.stockId, symbol: "TEST", name: "Test stock", sector: "Test", risk: "low", profile: "Test", openingPrice: 100 }],
    });

    // Margin on; borrow 5,000; short 50 (sell 150 holding 100) at 100.
    expect(bank.setMargin({ requestId: "restart-switch", on: true }).fresh).toBe(true);
    bank.borrow(team, { requestId: "restart-loan-1", amount: 5000 });
    m.orders.place(m.order("x", "buy", 150, 100));
    m.orders.place(m.order("team", "sell", 150));
    expect(m.entities.get(team)).toMatchObject({ cash: 30_000, debt: 5000, holdings: { [m.stockId]: -50 } });
    // A cancel, so the replay covers one.
    const resting = m.orders.place(m.order("team", "buy", 1, 1)).order;
    m.orders.cancel(m.stockId, resting.id, team);
    // The price runs to 400: 30,000 against 5,000 + 20,000, called.
    m.orders.place(m.order("y", "sell", 1, 400));
    m.orders.place(m.order("x", "buy", 1, 400));
    m.orders.place(m.order("y", "sell", 100, 400));
    expect(isCalled(m.entities.get(team), priceOf)).toBe(true);
    const [notice] = calls.check();
    events.push(notice!.id);
    // Repay all 5,000, then cover 33 + 1 at 400.
    expect(notice).toMatchObject({ repaid: 5000, covered: [{ quantity: 34, amount: 13_600 }], finished: true });
    expect(marginRatio(m.entities.get(team), priceOf)!).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    // A new loan, interest on it, a dividend charged to the short, a part repayment.
    bank.borrow(team, { requestId: "restart-loan-2", amount: 1000 });
    bank.interest({ requestId: `restart-interest-${m.stockId}` });
    const dividend = feed.dividend({ requestId: `restart-dividend-${m.stockId}`, stockId: m.stockId, perShare: 2 });
    expect(dividend.preview).toMatchObject({ shorts: 1, charged: 32 });
    bank.repay(team, { requestId: "restart-repay-1", amount: 500 });
    expect(m.entities.get(team)).toMatchObject({ cash: 11_868, debt: 520, holdings: { [m.stockId]: -16 } });

    await m.orders.flush();
    const old = new Map(m.entities.all().map((e) => [e.id, e]));

    // The restart: a fresh ledger and book from the rows alone, as index.ts builds them.
    const ids = new Set(Object.values(m.ids));
    const entities = new EntityService();
    for (const entity of await entityRepo.loadAll()) if (ids.has(entity.id)) entities.hydrate(entity);
    const orders = new OrderService(entities, () => true, undefined, rules);
    await orders.rehydrate(m.stockId);
    for (const id of ids) expect(entities.get(id), id).toEqual(old.get(id));
    expect(entities.get(team).averageCost[m.stockId]).toBe(old.get(team)!.averageCost[m.stockId]);
    expect(orders.resting()).toEqual(m.orders.resting());
    expect(orders.recentTrades(m.stockId)).toEqual(m.orders.recentTrades(m.stockId));

    // The switch as its row would read: the server restores the newest one.
    const [saved] = switches;
    expect(switches).toHaveLength(1);
    const { item, answer } = (saved as { feed: feedRepo.FeedWrite }).feed;
    const restored = new BankService({
      entities, writes: m.writes, priceOf, resting: () => orders.resting(), isBot: () => false, requests: new RequestMemory(),
    });
    restored.restoreMargin({ ...(item as feedRepo.LedgerEvent).details, ...answer });
    expect(restored.marginOn).toBe(true);
    restored.restoreMargin(null);
    expect(restored.marginOn).toBe(false);
    // A loan resent after the restart is answered, not lent again.
    restored.loadLoans("loan", await feedRepo.findAnswers("loan", REMEMBERED_REQUESTS));
    const before = entities.get(team);
    expect(restored.borrow(team, { requestId: "restart-loan-2", amount: 1000 })).toEqual({ amount: 1000, fresh: false });
    expect(entities.get(team)).toBe(before);
    // A call's state is memory only: the restarted service finds nobody to call.
    expect(new MarginCallService({ orders, entities, writes: m.writes, priceOf }).check()).toEqual([]);

    // Every write saved again, in order, as a retry after a lost reply would: no row changes.
    const snapshot = await rows(m);
    for (const entry of recorded) await saveWrite.save(entry);
    expect(await rows(m)).toEqual(snapshot);
  });
});

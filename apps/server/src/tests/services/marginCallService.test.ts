import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarginCallNotice } from "@trade-rush/shared";
import { CALL_TARGET_RATIO, MARGIN_CHECK_MS, MARGIN_NOTICE_KEEP_MS, MAX_CALL_ROUNDS } from "../../config/constants.js";
import { prisma } from "../../db/client.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { marginRatio } from "../../domain/bank/margin.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { availableTo, type Entity } from "../../domain/entities/entity.js";
import { EntityService } from "../../services/entityService.js";
import { MarginCallService } from "../../services/marginCallService.js";
import { createMarks } from "../../services/marks.js";
import { NO_MARGIN_RISK, OrderService, type OrderRules } from "../../services/orderService.js";
import { WriteQueue } from "../../services/writeQueue.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

type Market = Awaited<ReturnType<typeof createMarket>>;

describe("MarginCallService", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Market | undefined;
  /** Event rows the calls saved, deleted afterwards. */
  const events: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: events.splice(0) } } });
    await market?.cleanup();
    market = undefined;
  }, NETWORK_TIMEOUT_MS);

  /**
   * A test market with short sales on, `halted` refusing its stocks, and a call service over it.
   * `x` buys and `y` sells, to set prices and give a forced order someone to trade with.
   */
  async function setup(team: { cash: number; shares: number; debt?: number }, more: { name: string; cash: number; shares: number; debt?: number }[] = []) {
    const halted = new Set<string>();
    const priceOf = (stockId: string) => market!.orders.recentTrades(stockId).at(-1)?.price ?? 100;
    const rules: OrderRules = {
      assertTradable: (stockId) => {
        if (halted.has(stockId)) throw new OrderRejected("Trading in Test stock is halted.");
      },
      shortPolicy: () => ({ enabled: true, priceOf }),
      risk: () => NO_MARGIN_RISK,
      buyRoom: () => null,
    };
    const traders = [
      { name: "team", ...team },
      { name: "x", cash: 100_000, shares: 0 },
      { name: "y", cash: 0, shares: 200 },
      ...more,
    ];
    market = await createMarket(traders, undefined, undefined, rules);
    const { entities, ids, writes } = market;
    const pushed: Write[] = [];
    const push = writes.push.bind(writes);
    vi.spyOn(writes, "push").mockImplementation((entry: Write, keys?: string[]) => {
      pushed.push(entry);
      if ("feed" in entry) events.push(entry.feed.item.id);
      push(entry, keys);
    });
    for (const { name, debt } of traders) {
      if (!debt) continue;
      entities.commit([{ ...entities.get(ids[name]!), debt }]);
      await prisma.entity.update({ where: { id: ids[name]! }, data: { debt } });
    }
    const calls = new MarginCallService({ orders: market.orders, entities, writes, priceOf });
    return { ...market, calls, halted, pushed, priceOf };
  }

  /** y sells x one share at `price`, so it is the last price. */
  function tradeAt(price: number): void {
    market!.orders.place(market!.order("y", "sell", 1, price));
    market!.orders.place(market!.order("x", "buy", 1, price));
    expect(market!.orders.recentTrades(market!.stockId).at(-1)?.price).toBe(price);
  }

  /** What no trade, call or repayment may change: net cash, and shares of the stock. */
  function totals() {
    const all = market!.entities.all();
    const sum = (pick: (entity: Entity) => number) => Math.round(all.reduce((total, e) => total + pick(e), 0) * 100);
    return { net: sum((e) => e.cash - e.debt), shares: sum((e) => e.holdings[market!.stockId] ?? 0) };
  }

  function expectSound(before: ReturnType<typeof totals>): void {
    expect(totals()).toEqual(before);
    for (const entity of market!.entities.all()) {
      expect(entity.cash).toBeGreaterThanOrEqual(0);
      expect(entity.debt).toBeGreaterThanOrEqual(0);
      expect(availableTo(entity, market!.orders.resting()).cash).toBeGreaterThanOrEqual(0);
    }
  }

  const ratio = (m: Awaited<ReturnType<typeof setup>>) => marginRatio(m.entities.get(m.ids.team!), m.priceOf);

  it("sells whole shares at market to the best bids, after cancelling the team's own offer, and repays from the proceeds", async () => {
    const m = await setup({ cash: 0, shares: 100, debt: 6000 });
    const own = m.orders.place(m.order("team", "sell", 30, 150)).order;
    tradeAt(80);
    m.orders.place(m.order("x", "buy", 100, 80));
    const before = totals();
    // assets 100 x 80 = 8,000 against 6,000: 1.33, called.
    expect(ratio(m)).toBeCloseTo(8000 / 6000);

    const notices = m.calls.check();

    // Repay (1.75 x 6,000 - 8,000) / 0.75 = 3,333.34: 42 shares at 80 = 3,360.
    expect(notices).toEqual([{
      id: expect.any(String),
      at: expect.any(Number),
      repaid: 3333.34,
      sold: [{ stockId: m.stockId, quantity: 42, amount: 3360 }],
      covered: [],
      ratioBefore: 8000 / 6000,
      ratioAfter: ratio(m),
      finished: true,
    }]);
    expect(ratio(m)!).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    expect(m.entities.get(m.ids.team!)).toMatchObject({ cash: 26.66, debt: 2666.66, holdings: { [m.stockId]: 58 } });
    expect(m.orders.openOrders(m.ids.team!)).toEqual([]);
    expect(m.calls.inCall(m.ids.team!)).toBe(false);
    expectSound(before);

    // The cancel, the sale, one repayment carrying the notice id, then the notice: in that order.
    const kinds = m.pushed.slice(-4).map((w) => ("feed" in w ? w.feed.item.type : "placed" in w ? "placed" : "cancelled"));
    expect(kinds).toEqual(["cancelled", "placed", "repay", "margin_call"]);
    expect(m.pushed.at(-4)).toEqual({ cancelled: expect.objectContaining({ id: own.id }) });
    const repay = m.pushed.at(-2) as { feed: { item: { details: Record<string, unknown> }; credits: Entity[] } };
    expect(repay.feed.item.details).toEqual({ entityId: m.ids.team, amount: 3333.34, call: notices[0]!.id });
    expect(repay.feed.credits).toEqual([m.entities.get(m.ids.team!)]);
    expect(m.pushed.at(-1)).toEqual({
      feed: { item: { id: notices[0]!.id, type: "margin_call", postedAt: notices[0]!.at, details: { entityId: m.ids.team, ...notices[0] } }, credits: [] },
    });
    // A forced sale is an ordinary order with ordinary trades.
    expect(m.orders.recentTrades(m.stockId).at(-1)).toMatchObject({ price: 80, quantity: 42 });

    await m.orders.flush();
    const row = await prisma.entity.findUniqueOrThrow({ where: { id: m.ids.team! } });
    expect([row.cash.toNumber(), row.debt.toNumber()]).toEqual([26.66, 2666.66]);
  });

  it("at the averaged price, one share cannot call a team, real selling does, and a sale below the average still ends it", async () => {
    const m = await setup({ cash: 0, shares: 100, debt: 6000 });
    const markOf = createMarks({ openingPrice: () => 100, recentTrades: (stockId) => m.orders.recentTrades(stockId), isClosed: () => false });
    const calls = new MarginCallService({ orders: m.orders, entities: m.entities, writes: m.writes, priceOf: markOf });
    const ratioNow = () => marginRatio(m.entities.get(m.ids.team!), markOf)!;
    const trade = (quantity: number, price: number) => {
      m.orders.place(m.order("y", "sell", quantity, price));
      m.orders.place(m.order("x", "buy", quantity, price));
    };
    trade(60, 100);
    trade(1, 80);
    // At the last price the team would be at 1.33. The average is 99.80.
    expect(markOf(m.stockId)).toBe(99.8);
    expect(calls.check()).toEqual([]);

    trade(100, 80);
    m.orders.place(m.order("x", "buy", 100, 80));
    expect(markOf(m.stockId)).toBe(87.45);
    const before = totals();
    const [notice] = calls.check();
    // It sells at 80 what is counted at more, so it takes more than one step, all in the one check.
    expect(notice).toMatchObject({ finished: true });
    expect(ratioNow()).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    expectSound(before);
  });

  it("does not call a team at exactly 1.5", async () => {
    const m = await setup({ cash: 0, shares: 100, debt: 6000 });
    tradeAt(90);
    m.orders.place(m.order("x", "buy", 100, 90));

    expect(m.calls.check()).toEqual([]);
    expect(m.calls.inCall(m.ids.team!)).toBe(false);
    expect(m.entities.get(m.ids.team!).holdings[m.stockId]).toBe(100);
  });

  it("repays debt before covering a short, then covers with market buys of whole shares", async () => {
    const m = await setup({ cash: 2000, shares: 0, debt: 1000 });
    m.orders.place(m.order("x", "buy", 20, 100));
    // A short sale of 20 at 100: cash 4,000, liabilities 1,000 + 2,000 = 3,000.
    m.orders.place(m.order("team", "sell", 20));
    m.orders.place(m.order("y", "sell", 50, 100));
    const before = totals();

    const [notice] = m.calls.check();

    // Repay 1,000 (all the debt): 3,000 / 2,000. Cover 666.67 worth: 6 shares, then 1 more to pass 1.75.
    expect(notice).toMatchObject({ repaid: 1000, sold: [], covered: [{ stockId: m.stockId, quantity: 7, amount: 700 }], finished: true });
    expect(m.entities.get(m.ids.team!)).toMatchObject({ cash: 2300, debt: 0, holdings: { [m.stockId]: -13 } });
    expect(ratio(m)!).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    const order = m.pushed.flatMap((w) => ("feed" in w ? [w.feed.item.type] : "placed" in w && w.placed.order.entityId === m.ids.team ? ["placed"] : []));
    expect(order.slice(-4)).toEqual(["repay", "placed", "placed", "margin_call"]);
    expectSound(before);
  });

  it("covers a short-only team only with cash its resting buys have not reserved", async () => {
    const m = await setup({ cash: 500, shares: 0 });
    m.orders.place(m.order("x", "buy", 20, 100));
    m.orders.place(m.order("team", "sell", 20));
    // Cash 2,500, of which 2,300 is held for a resting buy.
    const bid = m.orders.place(m.order("team", "buy", 46, 50)).order;
    m.orders.place(m.order("y", "sell", 50, 100));
    const before = totals();

    const [notice] = m.calls.check();

    expect(notice).toMatchObject({ repaid: 0, covered: [{ stockId: m.stockId, quantity: 2, amount: 200 }], finished: false });
    expect(m.entities.get(m.ids.team!)).toMatchObject({ cash: 2300, holdings: { [m.stockId]: -18 } });
    expect(m.orders.openOrders(m.ids.team!)).toEqual([bid]);
    expect(m.calls.inCall(m.ids.team!)).toBe(true);
    expectSound(before);
  });

  it("leaves a call part done in a thin book, and finishes it on the next check once bids arrive", async () => {
    const m = await setup({ cash: 0, shares: 100, debt: 6000 });
    tradeAt(80);
    m.orders.place(m.order("x", "buy", 20, 80));
    const before = totals();

    const [first] = m.calls.check();

    expect(first).toMatchObject({ repaid: 1600, sold: [{ quantity: 20, amount: 1600 }], finished: false });
    expect(m.calls.inCall(m.ids.team!)).toBe(true);
    expect(ratio(m)!).toBeLessThan(1.5);
    expectSound(before);

    m.orders.place(m.order("x", "buy", 100, 80));
    const [second] = m.calls.check();

    // (1.75 x 4,400 - 6,400) / 0.75 = 1,733.34: 22 shares at 80.
    expect(second).toMatchObject({ repaid: 1733.34, sold: [{ quantity: 22, amount: 1760 }], finished: true });
    expect(second!.id).not.toBe(first!.id);
    expect(m.calls.inCall(m.ids.team!)).toBe(false);
    expect(ratio(m)!).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    expect(m.calls.recent(m.ids.team!)).toEqual([first, second]);
    expectSound(before);
  });

  it("waits while the stock is halted, leaving the team's own orders alone, and sells once it resumes", async () => {
    const m = await setup({ cash: 0, shares: 100, debt: 6000 });
    tradeAt(80);
    m.orders.place(m.order("x", "buy", 100, 80));
    const own = m.orders.place(m.order("team", "sell", 5, 150)).order;
    m.halted.add(m.stockId);
    const team = m.entities.get(m.ids.team!);

    const [waiting] = m.calls.check();

    // Told it is called, though nothing could be done yet.
    expect(waiting).toMatchObject({ repaid: 0, sold: [], covered: [], finished: false });
    expect(m.entities.get(m.ids.team!)).toBe(team);
    expect(m.orders.openOrders(m.ids.team!)).toEqual([own]);
    expect(m.calls.inCall(m.ids.team!)).toBe(true);
    // Nothing new to say on the next check while it still waits.
    expect(m.calls.check()).toEqual([]);

    m.halted.clear();
    const [done] = m.calls.check();
    expect(done).toMatchObject({ repaid: 3333.34, sold: [{ quantity: 42, amount: 3360 }], finished: true });
    expect(m.orders.openOrders(m.ids.team!)).toEqual([]);
  });

  it("tells a team with no cash and nothing to sell that it is called, once, and changes nothing", async () => {
    const m = await setup({ cash: 0, shares: 0, debt: 1000 });
    const before = totals();

    expect(m.calls.check()).toMatchObject([{ repaid: 0, sold: [], covered: [], ratioBefore: 0, ratioAfter: 0, finished: false }]);
    expect(m.calls.check()).toEqual([]);
    expect(m.calls.inCall(m.ids.team!)).toBe(true);
    expect(m.pushed.filter((w) => "placed" in w && w.placed.order.entityId === m.ids.team)).toEqual([]);
    expectSound(before);
  });

  it("handles a team called by another's forced sale in the second round of the same check", async () => {
    // Checked first, so its call can only come from a later round: a's sale is what calls it.
    const m = await setup({ cash: 0, shares: 100, debt: 5000 }, [{ name: "a", cash: 0, shares: 100, debt: 6000 }]);
    tradeAt(80);
    m.orders.place(m.order("x", "buy", 10, 80));
    m.orders.place(m.order("x", "buy", 300, 60));
    const before = totals();
    // At 80, team has 8,000 against 5,000: 1.6, not called; a has 8,000 against 6,000.
    expect(ratio(m)).toBe(1.6);
    const round = vi.spyOn(m.calls as unknown as { round: () => boolean }, "round");

    const notices = m.calls.check();

    // a's sale sweeps the bid at 80 into those at 60: (1.75 x 5,000 - 6,000) / 0.75 = 3,666.67, 62 shares.
    expect(notices).toMatchObject([
      { finished: true },
      { repaid: 3666.67, sold: [{ quantity: 62, amount: 3720 }], ratioBefore: 1.2, finished: true },
    ]);
    // Round 1: a; round 2: team, whose sale moved the price no further; round 3 finds no one.
    expect(round).toHaveBeenCalledTimes(3);
    for (const name of ["team", "a"]) {
      expect(marginRatio(m.entities.get(m.ids[name]!), m.priceOf)!).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    }
    expectSound(before);
  });

  it("stops after MAX_CALL_ROUNDS rounds however many calls keep coming", async () => {
    const m = await setup({ cash: 0, shares: 0, debt: 1000 });
    // A pathological book: every round reports orders placed.
    const round = vi.spyOn(m.calls as unknown as { round: () => boolean }, "round").mockReturnValue(true);

    m.calls.check();

    expect(MAX_CALL_ROUNDS).toBe(5);
    expect(round).toHaveBeenCalledTimes(MAX_CALL_ROUNDS);
  });
});

describe("MarginCallService timing", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** No stock, no orders: only the timing and the notices are under test. */
  function service(now = () => 0) {
    const entities = new EntityService();
    const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
    vi.spyOn(writes, "push").mockImplementation(() => undefined);
    const orders = new OrderService(entities, () => true, writes);
    let price = 100;
    const calls = new MarginCallService({ orders, entities, writes, priceOf: () => price, now });
    return { calls, entities, setPrice: (value: number) => (price = value) };
  }

  it("coalesces scheduled checks into one on the next turn, and none after stop", async () => {
    const { calls } = service();
    const check = vi.spyOn(calls, "check");

    calls.schedule();
    calls.schedule();
    calls.schedule();
    expect(check).not.toHaveBeenCalled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(check).toHaveBeenCalledTimes(1);

    const stop = calls.start();
    calls.schedule();
    stop();
    await new Promise((resolve) => setImmediate(resolve));
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("checks every MARGIN_CHECK_MS until stopped, leaving no timer", () => {
    vi.useFakeTimers();
    const { calls } = service();
    const check = vi.spyOn(calls, "check");

    const stop = calls.start();
    vi.advanceTimersByTime(MARGIN_CHECK_MS * 3);
    expect(check).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(MARGIN_CHECK_MS * 3);
    expect(check).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps running when a check or a listener throws, logging it", () => {
    vi.useFakeTimers();
    const { calls } = service();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(calls, "check").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const check = vi.mocked(calls.check);

    const stop = calls.start();
    vi.advanceTimersByTime(MARGIN_CHECK_MS * 2);
    stop();

    expect(check).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("ignores a check started while one is running", () => {
    const { calls, entities } = service();
    entities.hydrate({ id: "t", cash: 0, debt: 1000, holdings: {}, averageCost: {} });
    const inner: MarginCallNotice[][] = [];
    calls.onNotice(() => inner.push(calls.check()));

    expect(calls.check()).toHaveLength(1);
    expect(inner).toEqual([[]]);
  });

  it("sends each notice to its listeners, and keeps it for MARGIN_NOTICE_KEEP_MS", () => {
    let now = 1000;
    const { calls, entities } = service(() => now);
    entities.hydrate({ id: "t", cash: 0, debt: 1000, holdings: {}, averageCost: {} });
    entities.hydrate({ id: "u", cash: 500, debt: 0, holdings: {}, averageCost: {} });
    const heard: [string, MarginCallNotice][] = [];
    calls.onNotice((entityId, notice) => heard.push([entityId, notice]));

    const [notice] = calls.check();

    expect(notice!.at).toBe(1000);
    expect(heard).toEqual([["t", notice]]);
    expect(calls.recent("t")).toEqual([notice]);
    expect(calls.recent("u")).toEqual([]);
    now += MARGIN_NOTICE_KEEP_MS - 1;
    expect(calls.recent("t")).toEqual([notice]);
    now += 1;
    expect(calls.recent("t")).toEqual([]);
  });

  it("reports, on each timed check, teams whose ratio moved by 0.01 or more since last reported", () => {
    vi.useFakeTimers();
    const { calls, entities, setPrice } = service();
    // 10,000 cash + 10 x 100 against 5,000: 2.2.
    entities.hydrate({ id: "t", cash: 10_000, debt: 5000, holdings: { s: 10 }, averageCost: {} });
    entities.hydrate({ id: "u", cash: 500, debt: 0, holdings: { s: 10 }, averageCost: {} });
    const changed: string[] = [];
    calls.onRatioChange((entityId) => changed.push(entityId));
    const stop = calls.start();

    vi.advanceTimersByTime(MARGIN_CHECK_MS);
    expect(changed).toEqual(["t"]);
    setPrice(104.9); // 2.2098: under 0.01 of a change
    vi.advanceTimersByTime(MARGIN_CHECK_MS);
    expect(changed).toEqual(["t"]);
    setPrice(105); // 2.21
    vi.advanceTimersByTime(MARGIN_CHECK_MS);
    expect(changed).toEqual(["t", "t"]);
    // Nothing owed any more: reported once as gone.
    entities.commit([{ ...entities.get("t"), debt: 0 }]);
    vi.advanceTimersByTime(MARGIN_CHECK_MS * 2);
    expect(changed).toEqual(["t", "t", "t"]);
    stop();
  });
});

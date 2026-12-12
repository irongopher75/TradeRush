import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { buyRoom } from "../../domain/regulator/floatCap.js";
import { floatCapMessage } from "@trade-rush/shared";
import { NO_MARGIN_RISK, OPEN_RULES, OrderService, type OrderRules } from "../../services/orderService.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("OrderService", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Awaited<ReturnType<typeof createMarket>>;

  async function setup(isTradingOpen?: () => boolean, rules?: OrderRules) {
    market = await createMarket(
      [
        { name: "alice", cash: 1000, shares: 0 },
        { name: "bob", cash: 1000, shares: 10 },
        { name: "carol", cash: 1000, shares: 0 },
      ],
      isTradingOpen,
      undefined,
      rules,
    );
    return market;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await market.cleanup();
  }, NETWORK_TIMEOUT_MS);

  it("refuses orders until the market opens", async () => {
    let open = false;
    const { orders, order, stockId } = await setup(() => open);

    await expect(orders.submitOrder(order("bob", "sell", 1, 100))).rejects.toThrow(
      new OrderRejected("Trading has not started yet."),
    );
    expect(orders.getBook(stockId).asks).toHaveLength(0);

    open = true;
    await orders.submitOrder(order("bob", "sell", 1, 100));
    expect(orders.getBook(stockId).asks).toHaveLength(1);
  });

  const stored = (id: string) => prisma.order.count({ where: { id } });

  it("executes an order however long it waited for its turn", async () => {
    const { orders, order, stockId } = await setup();
    const realNow = Date.now;
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);

    const first = orders.submitOrder(order("bob", "sell", 1, 100));
    const waiting = orders.submitOrder(order("bob", "sell", 1, 110));
    skew = 3_600_000;
    await first;

    await expect(waiting).resolves.toMatchObject({ order: { status: "open" } });
    expect(orders.getBook(stockId).asks).toHaveLength(2);
  });

  it("reports bad input before checking funds or holdings", async () => {
    const { orders, order } = await setup();

    await expect(orders.submitOrder(order("alice", "sell", 1.5, 100))).rejects.toThrow(/whole number of shares/);
    await expect(orders.submitOrder(order("alice", "buy", 1e9, 100))).rejects.toThrow(/whole number of shares/);
  });

  it("fills a resting order only once when two buyers arrive together", async () => {
    const { orders, entities, order, ids, stockId } = await setup();
    await orders.submitOrder(order("bob", "sell", 5, 100));

    const [first, second] = await Promise.all([
      orders.submitOrder(order("alice", "buy", 5, 100)),
      orders.submitOrder(order("carol", "buy", 5, 100)),
    ]);

    expect(first.trades.length + second.trades.length).toBe(1);
    expect(entities.get(ids.bob!).holdings[stockId]).toBe(5);
    expect(entities.get(ids.bob!).cash).toBe(1500);
  });

  it("rejects a sell that needs shares already offered by a resting order", async () => {
    const { orders, order } = await setup();
    await orders.submitOrder(order("bob", "sell", 10, 100));

    await expect(orders.submitOrder(order("bob", "sell", 1, 110))).rejects.toThrow(/cannot sell/);
  });

  it("rejects a buy that needs cash already committed to a resting order", async () => {
    const { orders, order } = await setup();
    await orders.submitOrder(order("alice", "buy", 5, 100));

    await expect(orders.submitOrder(order("alice", "buy", 6, 100))).rejects.toThrow(/cannot afford/);
  });

  it("rejects a market buy that would spend cash committed to a resting order", async () => {
    const { orders, order, entities, ids } = await setup();
    await orders.submitOrder(order("alice", "buy", 8, 90));
    await orders.submitOrder(order("bob", "sell", 5, 100));

    await expect(orders.submitOrder(order("alice", "buy", 5))).rejects.toThrow(/cannot afford/);
    expect(entities.get(ids.alice!).cash).toBe(1000);
  });

  it("rejects participant mistakes as OrderRejected", async () => {
    const { orders, order, ids, stockId } = await setup();

    await expect(orders.submitOrder(order("alice", "sell", 1, 100))).rejects.toThrow(OrderRejected);
    await expect(orders.cancelOrder(stockId, "missing", ids.alice!)).rejects.toThrow(
      new OrderRejected("No open order to cancel."),
    );
  });

  it("refuses an order that would cross the sender's own, changing nothing until it is cancelled", async () => {
    const { orders, order, entities, ids, stockId } = await setup();
    const { order: own } = await orders.submitOrder(order("bob", "buy", 5, 95));
    await orders.submitOrder(order("carol", "buy", 1, 100));
    const bookBefore = orders.getBook(stockId);
    const bobBefore = entities.get(ids.bob!);
    await orders.flush();
    const write = vi.spyOn(prisma, "$queryRaw");
    const crossing = order("bob", "sell", 2, 95);

    // The whole order, though part of it could first have traded with carol.
    await expect(orders.submitOrder(crossing)).rejects.toThrow(
      new OrderRejected("This would cross your own order at ₹95.00 — cancel that one first."),
    );

    expect(write).not.toHaveBeenCalled();
    expect(await stored(crossing.id)).toBe(0);
    expect(orders.getBook(stockId)).toEqual(bookBefore);
    expect(entities.get(ids.bob!)).toEqual(bobBefore);
    expect(orders.recentTrades(stockId)).toHaveLength(0);

    await orders.cancelOrder(stockId, own.id, ids.bob!);
    const accepted = await orders.submitOrder(crossing);
    expect(accepted.trades).toHaveLength(1);
    await orders.flush();
    expect(await stored(crossing.id)).toBe(1);
  });

  it("still accepts a market order from someone with a resting order on the other side", async () => {
    const { orders, order } = await setup();
    await orders.submitOrder(order("bob", "sell", 5, 95));

    const { order: placed } = await orders.submitOrder(order("bob", "buy", 1));

    expect(placed.status).toBe("cancelled");
  });

  it("persists the average price paid for both sides of a trade", async () => {
    const { orders, order, ids, stockId } = await setup();
    await orders.submitOrder(order("bob", "sell", 2, 90));
    await orders.submitOrder(order("alice", "buy", 2, 90));
    await orders.flush();

    const saved = await entityRepo.loadAll();
    const averageOf = (id: string) => saved.find((entity) => entity.id === id)?.averageCost[stockId];
    expect(averageOf(ids.alice!)).toBe(90);
    expect(averageOf(ids.bob!)).toBe(100);
  });

  it("lets only the owner cancel an order", async () => {
    const { orders, order, ids, stockId } = await setup();
    const { order: resting } = await orders.submitOrder(order("bob", "sell", 5, 100));

    await expect(orders.cancelOrder(stockId, resting.id, ids.alice!)).rejects.toThrow(/No open order/);
    expect(orders.getBook(stockId).asks).toHaveLength(1);

    await orders.cancelOrder(stockId, resting.id, ids.bob!);
    expect(orders.getBook(stockId).asks).toHaveLength(0);
  });

  it("answers before the order is saved", async () => {
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => (unblock = resolve));
    market = await createMarket([{ name: "bob", cash: 1000, shares: 10 }], undefined, async (write) => {
      await blocked;
      await saveWrite.save(write);
    });
    const ask = market.order("bob", "sell", 5, 100);

    const { order: placed } = await market.orders.submitOrder(ask);

    expect(placed.status).toBe("open");
    expect(market.orders.getBook(market.stockId).asks).toHaveLength(1);
    expect(await stored(ask.id)).toBe(0);
    unblock();
    await market.orders.flush();
    expect(await stored(ask.id)).toBe(1);
  });

  it("keeps taking orders while saving fails, and saves them in order once it works", async () => {
    const { orders, order, entities, ids, stockId } = await setup();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("database down"));

    const ask = order("bob", "sell", 5, 100);
    // Both accepted before the first save has failed.
    const [, { trades }] = await Promise.all([
      orders.submitOrder(ask),
      orders.submitOrder(order("alice", "buy", 5, 100)),
    ]);
    expect(trades).toHaveLength(1);
    expect(entities.get(ids.alice!).cash).toBe(500);

    await orders.flush();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0])).toContain("2 writes waiting");
    expect(await prisma.order.findUnique({ where: { id: ask.id } })).toMatchObject({ status: "filled" });
    expect(await prisma.trade.count({ where: { stockId } })).toBe(1);
  });

  it("restores the same book and recent trades after a restart", async () => {
    const { orders, order, entities, stockId } = await setup();
    await orders.submitOrder(order("bob", "sell", 4, 100));
    await orders.submitOrder(order("alice", "buy", 6)); // market remainder of 2 must not rest
    await orders.submitOrder(order("bob", "sell", 3, 120));
    await orders.flush();

    const restarted = new OrderService(entities, () => true);
    await restarted.rehydrate(stockId);

    expect(restarted.getBook(stockId)).toEqual(orders.getBook(stockId));
    expect(restarted.recentTrades(stockId)).toEqual(orders.recentTrades(stockId));
    expect(restarted.recentTrades(stockId)).toHaveLength(1);
  });

  it("keeps the last 300 trades of a company, enough to fill a chart after a reconnect", async () => {
    market = await createMarket(
      [
        { name: "alice", cash: 100_000, shares: 0 },
        { name: "bob", cash: 1000, shares: 400 },
      ],
      () => true,
      // Only the in-memory list is under test, so nothing is saved.
      async () => {},
    );
    const { orders, order, stockId } = market;
    for (let i = 0; i < 320; i += 1) {
      const price = 100 + (i % 7);
      await orders.submitOrder(order("bob", "sell", 1, price));
      await orders.submitOrder(order("alice", "buy", 1, price));
    }

    const kept = orders.recentTrades(stockId);
    expect(kept).toHaveLength(300);
    expect(kept.at(-1)?.price).toBe(100 + (319 % 7));
    expect(kept.at(0)?.price).toBe(100 + (20 % 7));
  });

  it("restores the fills of one sweeping order in match order", async () => {
    const { orders, order, entities, stockId } = await setup();
    for (const price of [100, 101, 102, 103]) await orders.submitOrder(order("bob", "sell", 1, price));
    await orders.submitOrder(order("alice", "buy", 4));
    await orders.flush();

    const restarted = new OrderService(entities, () => true);
    await restarted.rehydrate(stockId);

    expect(restarted.recentTrades(stockId).map((trade) => trade.price)).toEqual([100, 101, 102, 103]);
  });

  describe("rules", () => {
    const shorts: OrderRules = { ...OPEN_RULES, shortPolicy: () => ({ enabled: true, priceOf: () => 100 }) };

    it("with a short policy on, a seller of 10 sells 15 and holds -5, saved as -5", async () => {
      const { orders, entities, order, ids, stockId } = await setup(undefined, shorts);
      await orders.submitOrder(order("alice", "buy", 15, 60));

      const { trades } = await orders.submitOrder(order("bob", "sell", 15, 60));

      expect(trades).toHaveLength(1);
      expect(entities.get(ids.bob!)).toMatchObject({ cash: 1900, holdings: { [stockId]: -5 }, averageCost: { [stockId]: 60 } });
      expect(entities.get(ids.alice!)).toMatchObject({ cash: 100, holdings: { [stockId]: 15 } });
      await orders.flush();
      const position = await prisma.position.findUnique({ where: { entityId_stockId: { entityId: ids.bob!, stockId } } });
      expect(position?.quantity).toBe(-5);
      expect(position?.averageCost.toNumber()).toBe(60);
      expect((await prisma.entity.findUnique({ where: { id: ids.bob! } }))?.cash.toNumber()).toBe(1900);
    });

    it("with OPEN_RULES the same sell is refused and nothing changes", async () => {
      const { orders, entities, order, ids, stockId } = await setup();
      await orders.submitOrder(order("alice", "buy", 15, 60));
      const bookBefore = orders.getBook(stockId);
      const bobBefore = entities.get(ids.bob!);

      await expect(orders.submitOrder(order("bob", "sell", 15, 60))).rejects.toThrow(
        new OrderRejected("You cannot sell 15 shares: you have 10 free."),
      );
      expect(orders.getBook(stockId)).toEqual(bookBefore);
      expect(entities.get(ids.bob!)).toEqual(bobBefore);
    });

    it("refuses a halted stock before any other check, changing nothing", async () => {
      const halted: OrderRules = {
        ...shorts,
        assertTradable: () => {
          throw new OrderRejected("Halted.");
        },
      };
      const { orders, entities, order, ids, stockId, writes } = await setup(undefined, halted);
      const push = vi.spyOn(writes, "push");
      const bobBefore = entities.get(ids.bob!);

      // Malformed too: the halt is reported first.
      expect(() => orders.place(order("bob", "sell", 1.5, 100))).toThrow(new OrderRejected("Halted."));
      expect(() => orders.place(order("bob", "sell", 1, 100))).toThrow(new OrderRejected("Halted."));
      expect(push).not.toHaveBeenCalled();
      expect(orders.getBook(stockId).asks).toHaveLength(0);
      expect(entities.get(ids.bob!)).toBe(bobBefore);
    });

    describe("the 25% float cap", () => {
      // Float 10 (bob's shares), so the cap is the 40-share minimum.
      const capped = (): OrderRules => ({
        ...OPEN_RULES,
        shortPolicy: () => ({ enabled: true, priceOf: () => 100 }),
        buyRoom: (entityId, stockId, resting) =>
          buyRoom(market.entities.get(entityId), market.entities.all(), stockId, resting),
      });

      it("accepts a buy exactly at the cap and refuses one more, changing nothing", async () => {
        const { orders, order, stockId } = await setup(undefined, capped());

        expect(() => orders.place(order("alice", "buy", 41, 1))).toThrow(new OrderRejected(floatCapMessage(41, 40)));
        expect(orders.getBook(stockId).bids).toHaveLength(0);
        orders.place(order("alice", "buy", 40, 1));
        expect(orders.getBook(stockId).bids).toHaveLength(1);
      });

      it("counts the ledger's resting buys", async () => {
        const { orders, order } = await setup(undefined, capped());
        orders.place(order("alice", "buy", 30, 1));

        expect(() => orders.place(order("alice", "buy", 11, 1))).toThrow(new OrderRejected(floatCapMessage(11, 10)));
        orders.place(order("alice", "buy", 10, 1));
        // Another ledger's resting buys do not.
        orders.place(order("carol", "buy", 40, 1));
      });

      it("refuses a market buy before it matches anything", async () => {
        const { orders, order, ids, entities } = await setup(undefined, capped());
        orders.place(order("bob", "sell", 10, 1));
        const aliceBefore = entities.get(ids.alice!);

        expect(() => orders.place(order("alice", "buy", 41))).toThrow(new OrderRejected(floatCapMessage(41, 40)));
        expect(orders.resting()).toHaveLength(1);
        expect(entities.get(ids.alice!)).toBe(aliceBefore);
      });

      it("lets a short cover first", async () => {
        const { orders, order } = await setup(undefined, capped());
        orders.place(order("alice", "buy", 15, 60));
        orders.place(order("bob", "sell", 15, 60)); // bob holds -5

        expect(() => orders.place(order("bob", "buy", 46, 1))).toThrow(new OrderRejected(floatCapMessage(46, 45)));
        orders.place(order("bob", "buy", 45, 1));
      });

      it("lets a ledger above the cap sell but not buy", async () => {
        market = await createMarket(
          [{ name: "alice", cash: 1000, shares: 10 }, { name: "bob", cash: 1000, shares: 100 }],
          undefined, undefined, capped(),
        );
        const { orders, order } = market;

        expect(() => orders.place(order("bob", "buy", 1, 1))).toThrow(new OrderRejected(floatCapMessage(1, 0)));
        orders.place(order("bob", "sell", 1, 1));
      });

      it("never refuses with OPEN_RULES", async () => {
        const { orders, order } = await setup();
        orders.place(order("alice", "buy", 500, 1));
      });
    });

    it("carries rules.risk in the portfolio, given the entity and every resting order", async () => {
      const risk = vi.fn(() => ({ ...NO_MARGIN_RISK, marginOn: true }));
      const { orders, entities, order, ids } = await setup(undefined, { ...OPEN_RULES, risk });
      const { order: resting } = await orders.submitOrder(order("bob", "sell", 2, 100));

      expect(orders.portfolio(ids.bob!).risk.marginOn).toBe(true);
      expect(risk).toHaveBeenLastCalledWith(entities.get(ids.bob!), [resting]);
      expect(orders.resting()).toEqual([resting]);
    });
  });

  describe("events", () => {
    it("calls every executed listener after memory is committed and the write pushed, even past one that throws", async () => {
      const { orders, entities, order, ids, writes } = await setup();
      const push = vi.spyOn(writes, "push");
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const seen: string[] = [];
      orders.onExecuted(() => {
        throw new Error("boom");
      });
      orders.onExecuted((result) => {
        // Memory and the queue already hold the order when a listener runs.
        seen.push(`${result.order.id} ${push.mock.calls.length} ${entities.get(ids.bob!).cash}`);
      });
      await orders.submitOrder(order("alice", "buy", 1, 100));

      const result = orders.place(order("bob", "sell", 1, 100));

      expect(seen.at(-1)).toBe(`${result.order.id} 2 1100`);
      expect(result.trades).toHaveLength(1);
      expect(logged).toHaveBeenCalledTimes(2);
    });

    it("calls no executed listener for a refused order", async () => {
      const { orders, order } = await setup();
      const listener = vi.fn();
      orders.onExecuted(listener);
      expect(() => orders.place(order("alice", "sell", 1, 100))).toThrow(OrderRejected);
      expect(listener).not.toHaveBeenCalled();
    });

    it("calls every cancelled listener with the cancelled order, sync and async alike", async () => {
      const { orders, order, ids, stockId } = await setup();
      const cancelled: string[] = [];
      orders.onCancelled((cancel) => cancelled.push(cancel.id));
      const first = orders.place(order("bob", "sell", 1, 120)).order;
      const second = orders.place(order("bob", "sell", 1, 130)).order;

      expect(orders.cancel(stockId, first.id, ids.bob!).status).toBe("cancelled");
      await orders.cancelOrder(stockId, second.id, ids.bob!);
      expect(() => orders.cancel(stockId, first.id, ids.bob!)).toThrow(OrderRejected);

      expect(cancelled).toEqual([first.id, second.id]);
      expect(orders.resting()).toEqual([]);
    });
  });
});

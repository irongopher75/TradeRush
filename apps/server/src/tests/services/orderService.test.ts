import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { OrderService } from "../../services/orderService.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("OrderService", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Awaited<ReturnType<typeof createMarket>>;

  async function setup(isTradingOpen?: () => boolean) {
    market = await createMarket(
      [
        { name: "alice", cash: 1000, shares: 0 },
        { name: "bob", cash: 1000, shares: 10 },
        { name: "carol", cash: 1000, shares: 0 },
      ],
      isTradingOpen,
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

  it("persists the average price paid for both sides of a trade", async () => {
    const { orders, order, ids, stockId } = await setup();
    await orders.submitOrder(order("bob", "sell", 2, 90));
    await orders.submitOrder(order("alice", "buy", 2, 90));

    const stored = await entityRepo.loadAll();
    const averageOf = (id: string) => stored.find((entity) => entity.id === id)?.averageCost[stockId];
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

  it("leaves memory untouched when the database write fails, then keeps working", async () => {
    const { orders, order, entities, ids, stockId } = await setup();
    await orders.submitOrder(order("bob", "sell", 5, 100));
    const bookBefore = orders.getBook(stockId);
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("database down"));

    await expect(orders.submitOrder(order("alice", "buy", 5, 100))).rejects.toThrow("database down");
    expect(orders.getBook(stockId)).toEqual(bookBefore);
    expect(entities.get(ids.alice!).cash).toBe(1000);

    const retry = await orders.submitOrder(order("alice", "buy", 5, 100));
    expect(retry.trades).toHaveLength(1);
  });

  it("restores the same book and recent trades after a restart", async () => {
    const { orders, order, entities, stockId } = await setup();
    await orders.submitOrder(order("bob", "sell", 4, 100));
    await orders.submitOrder(order("alice", "buy", 6)); // market remainder of 2 must not rest
    await orders.submitOrder(order("bob", "sell", 3, 120));

    const restarted = new OrderService(entities, () => true);
    await restarted.rehydrate(stockId);

    expect(restarted.getBook(stockId)).toEqual(orders.getBook(stockId));
    expect(restarted.recentTrades(stockId)).toEqual(orders.recentTrades(stockId));
    expect(restarted.recentTrades(stockId)).toHaveLength(1);
  });

  it("restores the fills of one sweeping order in match order", async () => {
    const { orders, order, entities, stockId } = await setup();
    for (const price of [100, 101, 102, 103]) await orders.submitOrder(order("bob", "sell", 1, price));
    await orders.submitOrder(order("alice", "buy", 4));

    const restarted = new OrderService(entities, () => true);
    await restarted.rehydrate(stockId);

    expect(restarted.recentTrades(stockId).map((trade) => trade.price)).toEqual([100, 101, 102, 103]);
  });
});

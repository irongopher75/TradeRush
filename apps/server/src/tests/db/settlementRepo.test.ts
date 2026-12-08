import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../../db/client.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("one statement per order", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Awaited<ReturnType<typeof createMarket>>;

  afterEach(() => market.cleanup(), NETWORK_TIMEOUT_MS);

  async function setup() {
    market = await createMarket([
      { name: "alice", cash: 10_000, shares: 0 },
      { name: "bob", cash: 1000, shares: 10 },
      { name: "carol", cash: 1000, shares: 10 },
    ]);
    return market;
  }

  /** Every row the market's orders can touch. */
  function rows() {
    const { stockId, ids } = market;
    return Promise.all([
      prisma.order.findMany({ where: { stockId }, orderBy: { id: "asc" } }),
      prisma.trade.findMany({ where: { stockId }, orderBy: { seq: "asc" } }),
      prisma.position.findMany({ where: { stockId }, orderBy: { entityId: "asc" } }),
      prisma.entity.findMany({ where: { id: { in: Object.values(ids) } }, orderBy: { id: "asc" } }),
    ]);
  }

  it("saves a sweep through three resting orders from two sellers exactly, in one statement", async () => {
    const { orders, order, ids } = await setup();
    const asks = [];
    for (const [name, quantity, price] of [["bob", 2, 100], ["carol", 3, 101], ["bob", 1, 102]] as const) {
      asks.push((await orders.submitOrder(order(name, "sell", quantity, price))).order);
    }
    const sweep = order("alice", "buy", 6);

    const queries: string[] = [];
    prisma.$on("query", ({ query }) => queries.push(query));
    await orders.submitOrder(sweep);
    expect(queries).toHaveLength(1);

    const [savedOrders, trades, positions, entities] = await rows();
    const byId = new Map(savedOrders.map((row) => [row.id, row]));
    expect(byId.get(sweep.id)).toMatchObject({
      entityId: ids.alice,
      side: "buy",
      type: "market",
      price: null,
      quantity: 6,
      filledQuantity: 6,
      status: "filled",
      createdAt: new Date(sweep.createdAt),
    });
    expect(byId.get(sweep.id)!.updatedAt.getTime()).toBeGreaterThanOrEqual(sweep.createdAt);
    for (const ask of asks) {
      expect(byId.get(ask.id)).toMatchObject({ filledQuantity: ask.quantity, status: "filled" });
    }

    // Match order, which is what "last price" after a restart is read from.
    expect(trades.map(({ price, quantity, sellOrderId, buyOrderId }) => ({
      price: price.toNumber(), quantity, sellOrderId, buyOrderId,
    }))).toEqual(asks.map((ask) => ({ price: ask.price, quantity: ask.quantity, sellOrderId: ask.id, buyOrderId: sweep.id })));
    expect(trades.map((trade) => trade.sellerEntityId)).toEqual([ids.bob, ids.carol, ids.bob]);

    const cash = Object.fromEntries(entities.map((row) => [row.id, row.cash.toNumber()]));
    expect(cash).toEqual({ [ids.alice!]: 9395, [ids.bob!]: 1302, [ids.carol!]: 1303 });
    const held = Object.fromEntries(
      positions.map((row) => [row.entityId, [row.quantity, row.averageCost.toNumber()]]),
    );
    expect(held).toEqual({ [ids.alice!]: [6, 100.8333], [ids.bob!]: [7, 100], [ids.carol!]: [7, 100] });
  });

  it("changes no row at all when a counterpart order is missing", async () => {
    const { orders, order } = await setup();
    const { order: ask } = await orders.submitOrder(order("bob", "sell", 2, 100));
    await prisma.order.delete({ where: { id: ask.id } });
    const before = await rows();

    await expect(orders.submitOrder(order("alice", "buy", 2, 100))).rejects.toThrow(/matched/);

    expect(await rows()).toEqual(before);
  });

  it("saves a cancel in one statement", async () => {
    const { orders, order, ids, stockId } = await setup();
    const { order: ask } = await orders.submitOrder(order("bob", "sell", 2, 100));

    const queries: string[] = [];
    prisma.$on("query", ({ query }) => queries.push(query));
    await orders.cancelOrder(stockId, ask.id, ids.bob!);

    expect(queries).toHaveLength(1);
    expect(await prisma.order.findUnique({ where: { id: ask.id } })).toMatchObject({ status: "cancelled" });
  });
});

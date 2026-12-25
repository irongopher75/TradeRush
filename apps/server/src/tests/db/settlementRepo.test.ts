import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db/client.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import * as saveWrite from "../../db/repositories/saveWrite.js";
import { OPEN_RULES } from "../../services/orderService.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("one statement per order", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Awaited<ReturnType<typeof createMarket>>;

  afterEach(async () => {
    vi.restoreAllMocks();
    await market.cleanup();
  }, NETWORK_TIMEOUT_MS);

  async function setup(write?: (entry: saveWrite.Write) => Promise<void>, shorts = false) {
    market = await createMarket(
      [
        { name: "alice", cash: 10_000, shares: 0 },
        { name: "bob", cash: 1000, shares: 10 },
        { name: "carol", cash: 1000, shares: 10 },
      ],
      undefined,
      write,
      shorts ? { ...OPEN_RULES, shortPolicy: () => ({ enabled: true, priceOf: () => 100 }) } : OPEN_RULES,
    );
    return market;
  }

  /** Statements sent while `run` and the saving it causes take place. */
  async function statements(run: () => Promise<unknown>): Promise<string[]> {
    await market.orders.flush();
    const queries: string[] = [];
    prisma.$on("query", ({ query }) => queries.push(query));
    await run();
    await market.orders.flush();
    // Prisma reports a query after the call that ran it has resolved.
    await vi.waitFor(() => expect(queries).not.toHaveLength(0));
    return queries;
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

    expect(await statements(() => orders.submitOrder(sweep))).toHaveLength(1);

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

  it("changes no row at all when a counterpart order is missing, and saves it all once it is back", async () => {
    const { orders, order } = await setup();
    const { order: ask } = await orders.submitOrder(order("bob", "sell", 2, 100));
    await orders.flush();
    const row = await prisma.order.delete({ where: { id: ask.id } });
    const before = await rows();
    const failed = new Promise((resolve) => vi.spyOn(console, "error").mockImplementation(resolve));

    await orders.submitOrder(order("alice", "buy", 2, 100));

    expect(String(await failed)).toMatch(/matched 0 of 1 counterpart orders/);
    expect(await rows()).toEqual(before);
    await prisma.order.create({ data: row });
    await orders.flush();
    expect(await prisma.trade.count({ where: { stockId: market.stockId } })).toBe(1);
  });

  it("recognises an order already saved by an attempt whose reply was lost", async () => {
    let loseReply = false;
    const { orders, order, ids, stockId } = await setup(async (write) => {
      await saveWrite.save(write);
      if (loseReply && !(loseReply = false)) throw new Error("connection reset");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await orders.submitOrder(order("bob", "sell", 2, 100));
    await orders.flush();
    const before = await rows();

    loseReply = true;
    const bought = await orders.submitOrder(order("alice", "buy", 2, 100));
    await orders.flush();

    expect(console.error).toHaveBeenCalledTimes(1);
    const [savedOrders, trades, , entities] = await rows();
    expect(savedOrders).toHaveLength(before[0].length + 1);
    expect(trades.map((trade) => trade.buyOrderId)).toEqual([bought.order.id]);
    expect(entities.find((row) => row.id === ids.alice)!.cash.toNumber()).toBe(9800);
    expect(await prisma.position.count({ where: { stockId, entityId: ids.alice } })).toBe(1);
  });

  it("saves orders and cancels waiting together in one statement, and only once", async () => {
    const recorded: saveWrite.Write[] = [];
    const { orders, order, ids, stockId } = await setup(async (write) => void recorded.push(write));
    const { order: ask } = await orders.submitOrder(order("bob", "sell", 5, 100));
    const { order: bought } = await orders.submitOrder(order("alice", "buy", 2, 100));
    await orders.cancelOrder(stockId, ask.id, ids.bob!);
    await orders.flush();

    expect(await statements(() => saveWrite.batch.write(recorded))).toHaveLength(1);
    const [savedOrders, trades, , entities] = await rows();
    expect(savedOrders.find((row) => row.id === ask.id)).toMatchObject({ filledQuantity: 2, status: "cancelled" });
    expect(trades.map((trade) => trade.buyOrderId)).toEqual([bought.id]);
    expect(entities.find((row) => row.id === ids.alice)!.cash.toNumber()).toBe(9800);

    const before = await rows();
    await saveWrite.batch.write(recorded); // As a retry after a lost reply would.
    expect(await rows()).toEqual(before);
  });

  it("saves a cancel in one statement", async () => {
    const { orders, order, ids, stockId } = await setup();
    const { order: ask } = await orders.submitOrder(order("bob", "sell", 2, 100));

    expect(await statements(() => orders.cancelOrder(stockId, ask.id, ids.bob!))).toHaveLength(1);
    expect(await prisma.order.findUnique({ where: { id: ask.id } })).toMatchObject({ status: "cancelled" });
  });

  it("saves a short position as a negative quantity, and reads it back the same", async () => {
    const { orders, order, entities, ids, stockId } = await setup(undefined, true);
    await orders.submitOrder(order("alice", "buy", 25, 100));
    await orders.submitOrder(order("bob", "sell", 15, 100));
    await orders.submitOrder(order("carol", "sell", 10, 100));
    await orders.submitOrder(order("bob", "sell", 5, 90)); // a second short sale, resting
    await orders.flush();

    const mine = new Set(Object.values(ids));
    const loaded = (await entityRepo.loadAll()).filter((entity) => mine.has(entity.id));
    expect(loaded.find((entity) => entity.id === ids.bob)).toMatchObject({ holdings: { [stockId]: -5 }, averageCost: { [stockId]: 100 }, cash: 2500 });
    expect(loaded.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...mine].sort().map((id) => entities.get(id)),
    );
  });
});

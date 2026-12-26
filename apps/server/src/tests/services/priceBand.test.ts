import { afterEach, describe, expect, it, vi } from "vitest";
import { priceBandMessage } from "@trade-rush/shared";
import { prisma } from "../../db/client.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { HaltService } from "../../services/haltService.js";
import { OPEN_RULES, type OrderRules } from "../../services/orderService.js";
import { callsFor, createMarket, haltsFor, NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("the price band over real orders", { timeout: NETWORK_TIMEOUT_MS }, () => {
  let market: Awaited<ReturnType<typeof createMarket>> | undefined;
  let halts: HaltService | undefined;
  const events: string[] = [];

  afterEach(async () => {
    halts?.stop();
    vi.restoreAllMocks();
    await market?.orders.flush();
    await prisma.eventLog.deleteMany({ where: { id: { in: events.splice(0) } } });
    await market?.cleanup();
  }, NETWORK_TIMEOUT_MS);

  /** One stock last traded at 100, its breaker and its price band wired as the server wires them. */
  async function setup(rules: Partial<OrderRules> = {}) {
    market = await createMarket(
      [
        { name: "x", cash: 100_000, shares: 0 },
        { name: "y", cash: 0, shares: 100 },
        { name: "z", cash: 0, shares: 100 },
      ],
      undefined,
      undefined,
      {
        ...OPEN_RULES,
        assertTradable: (stockId) => halts!.assertTradable(stockId),
        priceBand: (stockId) => halts!.priceBand(stockId),
        ...rules,
      },
    );
    const { writes, orders } = market;
    const push = writes.push.bind(writes);
    vi.spyOn(writes, "push").mockImplementation((entry: Write, keys?: string[]) => {
      if ("feed" in entry) events.push(entry.feed.item.id);
      push(entry, keys);
    });
    halts = haltsFor(market);
    orders.onExecuted((result) => halts!.recordTrades(result));
    return market;
  }

  it("refuses a limit order outside 10% of the recent price, either side, and changes nothing", async () => {
    const { orders, order, entities, stockId } = await setup();
    const ledger = entities.all();
    const refused = new OrderRejected(priceBandMessage({ min: 90, max: 110 }));

    for (const [name, side, price] of [["y", "sell", 80_000], ["y", "sell", 110.01], ["x", "buy", 89.99], ["x", "buy", 0.01]] as const) {
      expect(() => orders.place(order(name, side, 1, price))).toThrow(refused);
    }

    expect(orders.snapshot(stockId)).toEqual({ stockId, bids: [], asks: [] });
    expect(entities.all()).toEqual(ledger);
  });

  it("takes a limit order at either edge, and a trade there halts the stock", async () => {
    const { orders, order, stockId } = await setup();
    orders.place(order("x", "buy", 1, 90));
    orders.place(order("y", "sell", 1, 110));

    expect(orders.place(order("x", "buy", 1, 110)).trades).toHaveLength(1);
    expect(halts!.snapshot().halts).toMatchObject([{ stockId, reason: "breaker" }]);
  });

  it("stops a market order at the edge, leaving an older offer beyond it untouched", async () => {
    // The offers were in range when they were made; the price has since fallen away from the last one.
    let band = { min: 90, max: 110 };
    const { orders, order } = await setup({ priceBand: () => band });
    for (const price of [92, 99, 110]) orders.place(order("y", "sell", 1, price));
    band = { min: 81, max: 99 };

    const sweep = orders.place(order("x", "buy", 3));

    expect(sweep.trades.map(({ trade }) => trade.price)).toEqual([92, 99]);
    expect(sweep.order).toMatchObject({ filledQuantity: 2, status: "cancelled" });
    expect(orders.reachable(order("x", "buy", 1).stockId, "buy")).toEqual([]);
  });

  it("a margin call leaves a team's own offers alone while every bid is out of reach", async () => {
    let band = { min: 70, max: 110 };
    const { orders, order, entities, ids } = await setup({ priceBand: () => band });
    orders.place(order("x", "buy", 50, 70));
    const own = orders.place(order("z", "sell", 10, 105)).order;
    entities.commit([{ ...entities.get(ids.z!), debt: 8000 }]);
    band = { min: 90, max: 110 };
    const calls = callsFor(market!);

    calls.check();
    expect(orders.openOrders(ids.z!).map(({ id }) => id)).toEqual([own.id]);

    band = { min: 70, max: 110 };
    calls.check();
    expect(orders.openOrders(ids.z!)).toEqual([]);
    expect(entities.get(ids.z!).debt).toBeLessThan(8000);
  });
});

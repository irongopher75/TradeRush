import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db/client.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { FeedService } from "../../services/feedService.js";
import { HaltService } from "../../services/haltService.js";
import { OPEN_RULES } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { createMarket, NETWORK_TIMEOUT_MS } from "../fixtures.js";

describe("a halt over real orders", { timeout: NETWORK_TIMEOUT_MS }, () => {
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

  it("lets one sweeping order complete in full, then refuses every new order in the stock and allows cancels", async () => {
    market = await createMarket(
      [
        { name: "x", cash: 100_000, shares: 0 },
        { name: "y", cash: 0, shares: 100 },
      ],
      undefined,
      undefined,
      { ...OPEN_RULES, assertTradable: (stockId) => halts!.assertTradable(stockId) },
    );
    const { orders, order, entities, writes, stockId, ids } = market;
    const push = writes.push.bind(writes);
    vi.spyOn(writes, "push").mockImplementation((entry: Write, keys?: string[]) => {
      if ("feed" in entry) events.push(entry.feed.item.id);
      push(entry, keys);
    });
    const company = { id: stockId, symbol: "TEST", name: "Test stock", sector: "Test", risk: "low" as const, profile: "Test", openingPrice: 100 };
    const priceOf = (id: string) => orders.recentTrades(id).at(-1)?.price ?? 100;
    const feed = new FeedService({
      writes, entities, companies: [company], lastPrice: () => undefined, isTradingOpen: () => true, resting: () => orders.resting(),
    });
    halts = new HaltService({ companies: [company], priceOf, feed, writes, requests: new RequestMemory() });
    orders.onExecuted((result) => halts!.recordTrades(result));
    for (const price of [100, 105, 110, 115]) orders.place(order("y", "sell", 5, price));
    const spare = orders.place(order("y", "sell", 5, 200)).order;

    const sweep = orders.place(order("x", "buy", 20));

    expect(sweep.order.status).toBe("filled");
    expect(sweep.trades.map(({ trade }) => trade.price)).toEqual([100, 105, 110, 115]);
    expect(halts.snapshot().halts).toMatchObject([{ stockId, reason: "breaker" }]);
    expect(feed.recent().at(-1)!.headline).toBe("Trading in Test stock (TEST) is halted for 60 seconds after a 10% move.");

    const book = orders.snapshot(stockId);
    const ledger = entities.all();
    const pushed = vi.mocked(writes.push).mock.calls.length;
    const message = "Trading in Test stock is halted. It resumes in 60 seconds.";
    // A team's limit order, a margin call's market sell, a bot's small quote: all refused alike.
    expect(() => orders.place(order("x", "buy", 1, 200))).toThrow(new OrderRejected(message));
    expect(() => orders.place(order("y", "sell", 3))).toThrow(new OrderRejected(message));
    await expect(orders.submitOrder(order("y", "sell", 1, 116))).rejects.toThrow(new OrderRejected(message));
    expect(orders.snapshot(stockId)).toEqual(book);
    expect(entities.all()).toEqual(ledger);
    expect(vi.mocked(writes.push).mock.calls.length).toBe(pushed);

    await orders.cancelOrder(stockId, spare.id, ids.y!);
    expect(orders.openOrders(ids.y!)).toEqual([]);
  });
});

import { randomUUID } from "node:crypto";
import { prisma } from "../db/client.js";
import * as entityRepo from "../db/repositories/entityRepo.js";
import * as saveWrite from "../db/repositories/saveWrite.js";
import { RateLimiter } from "../domain/engine/rateLimiter.js";
import type { Order } from "../domain/engine/types.js";
import { BankService } from "../services/bankService.js";
import { EntityService } from "../services/entityService.js";
import { FeedService } from "../services/feedService.js";
import { GroupService } from "../services/groupService.js";
import { HaltService } from "../services/haltService.js";
import { MarginCallService } from "../services/marginCallService.js";
import { OPEN_RULES, OrderService, type OrderRules } from "../services/orderService.js";
import { RequestMemory } from "../services/requestMemory.js";
import { WriteQueue } from "../services/writeQueue.js";

/** For tests that place many orders as one team: the rate limit is covered on its own in sessionLimits.test.ts. */
export const noOrderLimit = (): RateLimiter => new RateLimiter(Infinity, 1);

/** Several serial round trips to a remote database need more than vitest's 5s default. */
export const NETWORK_TIMEOUT_MS = 60000;

/**
 * One throwaway stock plus entities in the real database, with cleanup. `write` stands in for
 * saving, to delay or fail it; `rules` for halts, short sales and risk.
 */
export async function createMarket(
  traders: { name: string; cash: number; shares: number }[],
  isTradingOpen: () => boolean = () => true,
  write: (entry: saveWrite.Write) => Promise<void> = saveWrite.save,
  rules: OrderRules = OPEN_RULES,
) {
  const suffix = randomUUID();
  const stock = await prisma.stock.create({
    data: {
      symbol: `TEST-${suffix}`,
      name: "Test stock",
      sector: "Test",
      risk: "low",
      profile: "Test stock",
      openingPrice: 100,
    },
  });
  const entities = new EntityService();
  // Real saving batches as the server does, so these tests and the load test cover it.
  const writes = new WriteQueue(write, write === saveWrite.save ? saveWrite.batch : undefined);
  const orders = new OrderService(entities, isTradingOpen, writes, rules);
  await orders.rehydrate(stock.id);
  const ids: Record<string, string> = {};

  for (const { name, cash, shares } of traders) {
    const entity = await entityRepo.create(`${name}-${suffix}`, name, cash);
    if (shares > 0) {
      await prisma.position.create({
        data: { entityId: entity.id, stockId: stock.id, quantity: shares, averageCost: 100 },
      });
    }
    entities.hydrate({
      ...entity,
      holdings: shares > 0 ? { [stock.id]: shares } : {},
      averageCost: shares > 0 ? { [stock.id]: 100 } : {},
    });
    ids[name] = entity.id;
  }

  function order(name: string, side: Order["side"], quantity: number, price?: number): Order {
    return {
      id: randomUUID(),
      entityId: ids[name]!,
      stockId: stock.id,
      side,
      type: price === undefined ? "market" : "limit",
      price,
      quantity,
      filledQuantity: 0,
      status: "open",
      createdAt: Date.now(),
    };
  }

  async function cleanup(): Promise<void> {
    // Rows still being saved would be written back after they are deleted.
    await orders.flush();
    const where = { stockId: stock.id };
    await prisma.trade.deleteMany({ where });
    await prisma.order.deleteMany({ where });
    await prisma.position.deleteMany({ where });
    await prisma.entity.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await prisma.stock.delete({ where: { id: stock.id } });
  }

  return { stockId: stock.id, entities, orders, writes, ids, order, cleanup };
}

/** A bank over a test market's ledger, margin switch off, prices at the fixture's opening price. */
export function bankFor(market: Awaited<ReturnType<typeof createMarket>>): BankService {
  return new BankService({
    entities: market.entities,
    writes: market.writes,
    priceOf: (stockId) => market.orders.recentTrades(stockId).at(-1)?.price ?? 100,
    resting: () => market.orders.resting(),
    isBot: () => false,
    requests: new RequestMemory(),
  });
}

/** Margin calls over a test market's ledger, prices as `bankFor`. Not started: tests call `check`. */
export function callsFor(market: Awaited<ReturnType<typeof createMarket>>): MarginCallService {
  return new MarginCallService({
    orders: market.orders,
    entities: market.entities,
    writes: market.writes,
    priceOf: (stockId) => market.orders.recentTrades(stockId).at(-1)?.price ?? 100,
  });
}

/**
 * Halts over a test market's one stock, named "Test stock" (TEST). Its breaker hears nothing and its
 * halts refuse nothing until the test wires it (`orders.onExecuted`, the market's `rules`). Call
 * `stop` after a halt with a timer.
 */
export function haltsFor(market: Awaited<ReturnType<typeof createMarket>>, feed?: FeedService): HaltService {
  return new HaltService({
    companies: [{ id: market.stockId, symbol: "TEST", name: "Test stock", sector: "Test", risk: "low", profile: "Test", openingPrice: 100 }],
    priceOf: (stockId) => market.orders.recentTrades(stockId).at(-1)?.price ?? 100,
    feed: feed ?? new FeedService({
      writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
      isTradingOpen: () => true, resting: () => market.orders.resting(),
    }),
    writes: market.writes,
    requests: new RequestMemory(),
  });
}

/** Breaks and groups over a test market's ledger, prices as `bankFor`, nobody in a margin call, no team merged. */
export function groupsFor(
  market: Awaited<ReturnType<typeof createMarket>>,
  feed?: FeedService,
  isSuspended?: (ownId: string) => boolean,
): GroupService {
  return new GroupService({
    isSuspended,
    feed: feed ?? new FeedService({
      writes: market.writes, entities: market.entities, companies: [], lastPrice: () => undefined,
      isTradingOpen: () => true, resting: () => market.orders.resting(),
    }),
    writes: market.writes,
    requests: new RequestMemory(),
    isTradingOpen: () => true,
    entities: market.entities,
    orders: market.orders,
    priceOf: (stockId) => market.orders.recentTrades(stockId).at(-1)?.price ?? 100,
    inCall: () => false,
  });
}

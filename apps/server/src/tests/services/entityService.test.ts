import { describe, expect, it } from "vitest";
import { EntityService } from "../../services/entityService.js";
import { createOrderBook } from "../../domain/engine/orderBook.js";
import { matchIncomingOrder } from "../../domain/engine/matcher.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import { NO_SHORTS, type ShortPolicy } from "../../domain/bank/margin.js";
import { shortLimitMessage } from "../../config/constants.js";

function makeOrder(overrides: Partial<Order> & Pick<Order, "id" | "entityId" | "side" | "quantity">): Order {
  return {
    stockId: "STOCK",
    type: "limit",
    filledQuantity: 0,
    status: "open",
    createdAt: 0,
    ...overrides,
  };
}

describe("EntityService", () => {
  it("validateOrder rejects a buy order the entity can't afford and a sell beyond holdings", () => {
    const service = new EntityService();
    service.register("buyer", 50);
    service.register("seller", 0);

    const unaffordableBuy = makeOrder({ id: "o1", entityId: "buyer", side: "buy", price: 100, quantity: 1 });
    expect(() => service.validateOrder(unaffordableBuy)).toThrow(/cannot afford/);

    const overSell = makeOrder({ id: "o2", entityId: "seller", side: "sell", price: 100, quantity: 1 });
    expect(() => service.validateOrder(overSell)).toThrow(/cannot sell/);
  });

  it("words rejections for the participant, with no ids", () => {
    const service = new EntityService();
    service.register("trader", 100000);

    const buy = makeOrder({ id: "o1", entityId: "trader", side: "buy", price: 1500, quantity: 100 });
    expect(() => service.validateOrder(buy)).toThrow(
      new OrderRejected("You cannot afford this order: ₹1,50,000.00 needed, ₹1,00,000.00 free."),
    );

    const sell = makeOrder({ id: "o2", entityId: "trader", side: "sell", price: 100, quantity: 1500 });
    expect(() => service.validateOrder(sell)).toThrow(
      new OrderRejected("You cannot sell 1,500 shares: you have 0 free."),
    );
    expect(() => service.validateOrder({ ...sell, quantity: 1 })).toThrow(
      new OrderRejected("You cannot sell 1 share: you have 0 free."),
    );
  });

  it("settleTrade rejects settling a trade against the same entity on both sides", () => {
    const service = new EntityService();
    service.register("alice", 1000);
    service.get("alice").holdings["STOCK"] = 10;

    const trade = {
      id: "t1",
      stockId: "STOCK",
      buyOrderId: "o1",
      sellOrderId: "o2",
      price: 100,
      quantity: 1,
      executedAt: 0,
    };

    expect(() => service.settleTrade(trade, "alice", "alice")).toThrow(/same entity/);
  });

  it("validateOrder accepts a buy order within cash and a sell within holdings", () => {
    const service = new EntityService();
    service.register("buyer", 1000);
    service.register("seller", 0);
    service.get("seller").holdings["STOCK"] = 5;

    expect(() =>
      service.validateOrder(makeOrder({ id: "o1", entityId: "buyer", side: "buy", price: 100, quantity: 5 })),
    ).not.toThrow();
    expect(() =>
      service.validateOrder(makeOrder({ id: "o2", entityId: "seller", side: "sell", price: 100, quantity: 5 })),
    ).not.toThrow();
  });

  it("runs a scripted sequence of orders through the engine and settles trades with correct final balances", () => {
    const entities = new EntityService();
    entities.register("alice", 1000);
    entities.register("bob", 1000);
    entities.get("bob").holdings["STOCK"] = 10;

    let book = createOrderBook("STOCK");

    // bob rests a sell: 10 STOCK @ 100
    const bobSell = makeOrder({ id: "bob-sell-1", entityId: "bob", side: "sell", price: 100, quantity: 10, createdAt: 1 });
    entities.validateOrder(bobSell);
    ({ book } = matchIncomingOrder(book, bobSell, 1));

    // alice buys 6 of them @ 100
    const aliceBuy = makeOrder({ id: "alice-buy-1", entityId: "alice", side: "buy", price: 100, quantity: 6, createdAt: 2 });
    entities.validateOrder(aliceBuy);
    const buyResult = matchIncomingOrder(book, aliceBuy, 2);
    book = buyResult.book;
    for (const trade of buyResult.trades) {
      entities.settleTrade(trade, "alice", "bob");
    }

    expect(entities.get("alice").cash).toBe(1000 - 6 * 100);
    expect(entities.get("alice").holdings["STOCK"]).toBe(6);
    expect(entities.get("bob").cash).toBe(1000 + 6 * 100);
    expect(entities.get("bob").holdings["STOCK"]).toBe(4);

    // alice sells 2 back @ 110, a new resting buy from bob
    const bobBuy = makeOrder({ id: "bob-buy-1", entityId: "bob", side: "buy", price: 110, quantity: 2, createdAt: 3 });
    entities.validateOrder(bobBuy);
    ({ book } = matchIncomingOrder(book, bobBuy, 3));

    const aliceSell = makeOrder({ id: "alice-sell-1", entityId: "alice", side: "sell", price: 110, quantity: 2, createdAt: 4 });
    entities.validateOrder(aliceSell);
    const sellResult = matchIncomingOrder(book, aliceSell, 4);
    book = sellResult.book;
    for (const trade of sellResult.trades) {
      entities.settleTrade(trade, "bob", "alice");
    }

    expect(entities.get("alice").cash).toBe(400 + 2 * 110);
    expect(entities.get("alice").holdings["STOCK"]).toBe(4);
    expect(entities.get("bob").cash).toBe(1600 - 2 * 110);
    expect(entities.get("bob").holdings["STOCK"]).toBe(6);

    expect(entities.get("alice").cash).toBeGreaterThanOrEqual(0);
    expect(entities.get("bob").cash).toBeGreaterThanOrEqual(0);
  });

  describe("short sales", () => {
    const shorts: ShortPolicy = { enabled: true, priceOf: () => 100 };
    function holder(): EntityService {
      const service = new EntityService();
      service.register("seller", 0);
      service.get("seller").holdings["STOCK"] = 10;
      return service;
    }
    const sell = (id: string, quantity: number) => makeOrder({ id, entityId: "seller", side: "sell", price: 100, quantity });

    it("with NO_SHORTS a sell over the free holding is refused as before", () => {
      expect(() => holder().validateOrder(sell("o1", 15), [], NO_SHORTS)).toThrow(
        new OrderRejected("You cannot sell 15 shares: you have 10 free."),
      );
    });

    it("never words a short holding as negative shares free", () => {
      const service = holder();
      service.get("seller").holdings["STOCK"] = -5;
      expect(() => service.validateOrder(sell("o1", 1))).toThrow(
        new OrderRejected("You cannot sell 1 share: you have 0 free."),
      );
    });

    it("with a policy on, the same sell passes", () => {
      expect(() => holder().validateOrder(sell("o1", 15), [], shorts)).not.toThrow();
    });

    it("refuses a second resting short sell that would pass the limit together with the first", () => {
      const service = holder();
      const first = sell("o1", 300); // 290 short: ₹29,000
      expect(() => service.validateOrder(first, [], shorts)).not.toThrow();
      expect(() => service.validateOrder(sell("o2", 250), [], shorts)).not.toThrow(); // alone: ₹24,000
      expect(() => service.validateOrder(sell("o2", 250), [first], shorts)).toThrow(
        new OrderRejected(shortLimitMessage(21_000)),
      );
    });

    it("leaves a buy unaffected", () => {
      const service = holder();
      service.register("buyer", 50);
      const buy = makeOrder({ id: "o1", entityId: "buyer", side: "buy", price: 100, quantity: 1 });
      expect(() => service.validateOrder(buy, [], shorts)).toThrow(/cannot afford/);
      expect(() => service.validateOrder({ ...buy, price: 50 }, [], shorts)).not.toThrow();
    });
  });
});

import { describe, expect, it } from "vitest";
import { createOrderBook, insertResting, priceLevels } from "./orderBook.js";
import { assertNoSelfCross, cancelOrder, matchIncomingOrder } from "./matcher.js";
import type { Order } from "./types.js";
import { OrderRejected } from "./rejection.js";

function makeOrder(overrides: Partial<Order> & Pick<Order, "id" | "side" | "quantity">): Order {
  return {
    entityId: "entity-1",
    stockId: "STOCK",
    type: "limit",
    filledQuantity: 0,
    status: "open",
    createdAt: 0,
    ...overrides,
  };
}

describe("matchIncomingOrder", () => {
  it("fully fills a limit order against a resting order at the same price", () => {
    const book = createOrderBook("STOCK");
    const resting = makeOrder({ id: "sell-1", side: "sell", price: 100, quantity: 10, createdAt: 1, entityId: "entity-2" });
    const { book: bookWithAsk } = matchIncomingOrder(book, resting, 1);

    const incoming = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 10, createdAt: 2 });
    const result = matchIncomingOrder(bookWithAsk, incoming, 2);

    expect(result.order.status).toBe("filled");
    expect(result.order.filledQuantity).toBe(10);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ price: 100, quantity: 10 });
    expect(result.book.asks).toHaveLength(0);
    expect(result.book.bids).toHaveLength(0);
    expect(result.restingUpdates).toHaveLength(1);
    expect(result.restingUpdates[0]).toMatchObject({ id: "sell-1", filledQuantity: 10, status: "filled" });
  });

  it("partially fills when the incoming order is larger than the resting order", () => {
    const book = createOrderBook("STOCK");
    const resting = makeOrder({ id: "sell-1", side: "sell", price: 100, quantity: 4, createdAt: 1, entityId: "entity-2" });
    const { book: bookWithAsk } = matchIncomingOrder(book, resting, 1);

    const incoming = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 10, createdAt: 2 });
    const result = matchIncomingOrder(bookWithAsk, incoming, 2);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.quantity).toBe(4);
    expect(result.order.status).toBe("partial");
    expect(result.order.filledQuantity).toBe(4);
    expect(result.book.asks).toHaveLength(0);
    expect(result.book.bids).toHaveLength(1);
    expect(result.book.bids[0]).toMatchObject({ id: "buy-1", filledQuantity: 4, status: "partial" });
  });

  it("does not match a cancelled order", () => {
    const book = createOrderBook("STOCK");
    const resting = makeOrder({ id: "sell-1", side: "sell", price: 100, quantity: 10, createdAt: 1 });
    const { book: bookWithAsk } = matchIncomingOrder(book, resting, 1);

    const { book: bookAfterCancel, order: cancelled } = cancelOrder(bookWithAsk, "sell-1");
    expect(cancelled?.status).toBe("cancelled");
    expect(bookAfterCancel.asks).toHaveLength(0);

    const incoming = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 10, createdAt: 2 });
    const result = matchIncomingOrder(bookAfterCancel, incoming, 2);

    expect(result.trades).toHaveLength(0);
    expect(result.order.status).toBe("open");
    expect(result.book.bids).toHaveLength(1);
  });

  it("matches two orders crossing the spread at the resting order's price", () => {
    const book = createOrderBook("STOCK");
    const restingSell = makeOrder({ id: "sell-1", side: "sell", price: 95, quantity: 5, createdAt: 1, entityId: "entity-2" });
    const { book: bookWithAsk } = matchIncomingOrder(book, restingSell, 1);

    const incomingBuy = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 5, createdAt: 2 });
    const result = matchIncomingOrder(bookWithAsk, incomingBuy, 2);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.price).toBe(95);
    expect(result.order.status).toBe("filled");
    expect(result.book.asks).toHaveLength(0);
    expect(result.book.bids).toHaveLength(0);
  });

  it("respects price-time priority across two resting orders at the same price", () => {
    const book = createOrderBook("STOCK");
    const first = makeOrder({ id: "sell-1", side: "sell", price: 100, quantity: 5, createdAt: 1, entityId: "entity-2" });
    const second = makeOrder({ id: "sell-2", side: "sell", price: 100, quantity: 5, createdAt: 2, entityId: "entity-3" });
    const { book: bookWithFirst } = matchIncomingOrder(book, first, 1);
    const { book: bookWithBoth } = matchIncomingOrder(bookWithFirst, second, 2);

    const incoming = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 5, createdAt: 3 });
    const result = matchIncomingOrder(bookWithBoth, incoming, 3);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.sellOrderId).toBe("sell-1");
    expect(result.book.asks).toHaveLength(1);
    expect(result.book.asks[0]!.id).toBe("sell-2");
  });

  it("does not cross the spread when a limit order's price doesn't reach the resting order", () => {
    const book = createOrderBook("STOCK");
    const restingSell = makeOrder({ id: "sell-1", side: "sell", price: 105, quantity: 5, createdAt: 1 });
    const { book: bookWithAsk } = matchIncomingOrder(book, restingSell, 1);

    const incomingBuy = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 5, createdAt: 2 });
    const result = matchIncomingOrder(bookWithAsk, incomingBuy, 2);

    expect(result.trades).toHaveLength(0);
    expect(result.order.status).toBe("open");
    expect(result.book.bids).toHaveLength(1);
    expect(result.book.asks).toHaveLength(1);
  });

  it("fills a market order against the best resting price regardless of its own price", () => {
    const book = createOrderBook("STOCK");
    const restingSell = makeOrder({ id: "sell-1", side: "sell", price: 110, quantity: 5, createdAt: 1, entityId: "entity-2" });
    const { book: bookWithAsk } = matchIncomingOrder(book, restingSell, 1);

    const marketBuy = makeOrder({ id: "buy-1", side: "buy", type: "market", quantity: 5, createdAt: 2 });
    const result = matchIncomingOrder(bookWithAsk, marketBuy, 2);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.price).toBe(110);
    expect(result.order.status).toBe("filled");
  });

  it.each([
    { side: "buy", prices: [100, 110, 111], worst: 110, left: 111 },
    { side: "sell", prices: [100, 90, 89], worst: 90, left: 89 },
  ] as const)("stops a market $side at the worst price it is allowed, cancelling the rest", ({ side, prices, worst, left }) => {
    let book = createOrderBook("STOCK");
    for (const [index, price] of prices.entries()) {
      const resting = makeOrder({ id: `r${index}`, side: side === "buy" ? "sell" : "buy", price, quantity: 1, entityId: "entity-2" });
      book = matchIncomingOrder(book, resting, 1).book;
    }

    const result = matchIncomingOrder(book, makeOrder({ id: "m", side, type: "market", quantity: 3 }), 2, worst);

    expect(result.trades.map(({ price }) => price)).toEqual(prices.slice(0, 2));
    expect(result.order).toMatchObject({ filledQuantity: 2, status: "cancelled" });
    expect([...result.book.asks, ...result.book.bids].map(({ price }) => price)).toEqual([left]);
  });

  it("does not rest an unfilled market order in the book", () => {
    const book = createOrderBook("STOCK");
    const marketBuy = makeOrder({ id: "buy-1", side: "buy", type: "market", quantity: 5, createdAt: 1 });
    const result = matchIncomingOrder(book, marketBuy, 1);

    expect(result.trades).toHaveLength(0);
    expect(result.order.status).toBe("cancelled");
    expect(result.book.bids).toHaveLength(0);
  });

  it("skips a resting order from the same entity (self-trade prevention) and matches the next one", () => {
    const book = createOrderBook("STOCK");
    const ownSell = makeOrder({ id: "sell-own", side: "sell", price: 100, quantity: 5, createdAt: 1, entityId: "entity-1" });
    const otherSell = makeOrder({ id: "sell-other", side: "sell", price: 100, quantity: 5, createdAt: 2, entityId: "entity-2" });
    const { book: bookWithOwn } = matchIncomingOrder(book, ownSell, 1);
    const { book: bookWithBoth } = matchIncomingOrder(bookWithOwn, otherSell, 2);

    const incoming = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 5, createdAt: 3, entityId: "entity-1" });
    const result = matchIncomingOrder(bookWithBoth, incoming, 3);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.sellOrderId).toBe("sell-other");
    expect(result.order.status).toBe("filled");
    expect(result.book.asks).toHaveLength(1);
    expect(result.book.asks[0]!.id).toBe("sell-own");
  });

  it("leaves an order unmatched when the only crossing resting orders are from the same entity", () => {
    const book = createOrderBook("STOCK");
    const ownSell = makeOrder({ id: "sell-own", side: "sell", price: 100, quantity: 5, createdAt: 1, entityId: "entity-1" });
    const { book: bookWithOwn } = matchIncomingOrder(book, ownSell, 1);

    const incoming = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 5, createdAt: 2, entityId: "entity-1" });
    const result = matchIncomingOrder(bookWithOwn, incoming, 2);

    expect(result.trades).toHaveLength(0);
    expect(result.order.status).toBe("open");
    expect(result.book.bids).toHaveLength(1);
    expect(result.book.asks).toHaveLength(1);
  });

  it("rejects an order with zero or negative quantity", () => {
    const book = createOrderBook("STOCK");
    const zeroQty = makeOrder({ id: "buy-1", side: "buy", price: 100, quantity: 0, createdAt: 1 });
    const negativeQty = makeOrder({ id: "buy-2", side: "buy", price: 100, quantity: -5, createdAt: 1 });

    expect(() => matchIncomingOrder(book, zeroQty, 1)).toThrow("Enter a whole number of shares from 1 to 10,00,000.");
    expect(() => matchIncomingOrder(book, negativeQty, 1)).toThrow("Enter a whole number of shares from 1 to 10,00,000.");
  });

  it("rejects a limit order with a missing or non-positive price", () => {
    const book = createOrderBook("STOCK");
    const missingPrice = makeOrder({ id: "buy-1", side: "buy", quantity: 5, createdAt: 1 });
    const zeroPrice = makeOrder({ id: "buy-2", side: "buy", price: 0, quantity: 5, createdAt: 1 });
    const negativePrice = makeOrder({ id: "buy-3", side: "buy", price: -10, quantity: 5, createdAt: 1 });

    expect(() => matchIncomingOrder(book, missingPrice, 1)).toThrow("Enter a price above ₹0, with at most two decimals.");
    expect(() => matchIncomingOrder(book, zeroPrice, 1)).toThrow("Enter a price above ₹0, with at most two decimals.");
    expect(() => matchIncomingOrder(book, negativePrice, 1)).toThrow("Enter a price above ₹0, with at most two decimals.");
  });
});

describe("cancelOrder", () => {
  it("is a no-op for an order that isn't resting", () => {
    const book = createOrderBook("STOCK");
    const result = cancelOrder(book, "does-not-exist");
    expect(result.order).toBeUndefined();
    expect(result.book).toBe(book);
  });
});

describe("matchIncomingOrder input and market remainder", () => {
  it.each([1, 4])("cancels the unfilled remainder of a market order (filled up to %i)", (liquidity) => {
    const ask = makeOrder({ id: "sell-1", side: "sell", price: 100, quantity: liquidity, entityId: "entity-2" });
    const { book } = matchIncomingOrder(createOrderBook("STOCK"), ask, 1);

    const result = matchIncomingOrder(book, makeOrder({ id: "buy-1", side: "buy", type: "market", quantity: 5 }), 2);

    expect(result.order.status).toBe("cancelled");
    expect(result.order.filledQuantity).toBe(liquidity);
  });

  it.each([
    { quantity: Number.NaN, price: 100 },
    { quantity: 1.5, price: 100 },
    { quantity: 1, price: Number.NaN },
    { quantity: 1, price: Number.POSITIVE_INFINITY },
    { quantity: 1, price: 100.005 },
  ])("rejects quantity $quantity at price $price", ({ quantity, price }) => {
    const order = makeOrder({ id: "buy-1", side: "buy", quantity, price });
    expect(() => matchIncomingOrder(createOrderBook("STOCK"), order, 1)).toThrow(OrderRejected);
  });
});

describe("assertNoSelfCross", () => {
  /** A book holding these resting orders, all from entity-1 unless said otherwise. */
  function bookWith(...resting: (Pick<Order, "side" | "price"> & { entityId?: string })[]) {
    return resting.reduce(
      (book, order, i) => insertResting(book, makeOrder({ id: `r${i}`, quantity: 5, ...order })),
      createOrderBook("STOCK"),
    );
  }
  const incoming = (side: Order["side"], price?: number) =>
    makeOrder({ id: "new", side, price, quantity: 1, type: price === undefined ? "market" : "limit" });
  const refusal = (price: string) =>
    new OrderRejected(`This would cross your own order at ₹${price} — cancel that one first.`);

  it.each([95, 96])("refuses a buy at %d against an own sell at 95", (price) => {
    const book = bookWith({ side: "sell", price: 95 });
    expect(() => assertNoSelfCross(book, incoming("buy", price))).toThrow(refusal("95.00"));
  });

  it.each([95, 94])("refuses a sell at %d against an own buy at 95", (price) => {
    const book = bookWith({ side: "buy", price: 95 });
    expect(() => assertNoSelfCross(book, incoming("sell", price))).toThrow(refusal("95.00"));
  });

  it("allows own orders that would not cross", () => {
    expect(() => assertNoSelfCross(bookWith({ side: "sell", price: 95 }), incoming("buy", 94))).not.toThrow();
    expect(() => assertNoSelfCross(bookWith({ side: "buy", price: 95 }), incoming("sell", 96))).not.toThrow();
    expect(() => assertNoSelfCross(bookWith({ side: "buy", price: 95 }), incoming("buy", 99))).not.toThrow();
  });

  it("names the own order that would be hit first", () => {
    const sells = bookWith({ side: "sell", price: 1_00_001 }, { side: "sell", price: 1_00_000 });
    expect(() => assertNoSelfCross(sells, incoming("buy", 1_00_002))).toThrow(refusal("1,00,000.00"));
    const buys = bookWith({ side: "buy", price: 90 }, { side: "buy", price: 92.5 });
    expect(() => assertNoSelfCross(buys, incoming("sell", 80))).toThrow(refusal("92.50"));
  });

  it("refuses the whole order even when another entity's offer is better", () => {
    const book = bookWith({ side: "sell", price: 90, entityId: "entity-2" }, { side: "sell", price: 95 });
    expect(() => assertNoSelfCross(book, incoming("buy", 95))).toThrow(refusal("95.00"));
  });

  it("ignores another entity's orders", () => {
    const book = bookWith({ side: "sell", price: 95, entityId: "entity-2" });
    expect(() => assertNoSelfCross(book, incoming("buy", 100))).not.toThrow();
  });

  it("leaves market orders alone", () => {
    const book = bookWith({ side: "sell", price: 95 }, { side: "buy", price: 90 });
    expect(() => assertNoSelfCross(book, incoming("buy"))).not.toThrow();
    expect(() => assertNoSelfCross(book, incoming("sell"))).not.toThrow();
  });
});

describe("priceLevels", () => {
  it("totals unfilled shares per price, keeping the book's order", () => {
    const asks = [
      makeOrder({ id: "a", side: "sell", price: 100, quantity: 5, filledQuantity: 3 }),
      makeOrder({ id: "b", side: "sell", price: 100, quantity: 1, entityId: "entity-2" }),
      makeOrder({ id: "c", side: "sell", price: 101, quantity: 4 }),
    ];

    expect(priceLevels(asks)).toEqual([
      { price: 100, quantity: 3 },
      { price: 101, quantity: 4 },
    ]);
  });
});

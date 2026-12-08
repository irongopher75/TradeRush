import type { PriceLevel } from "@trade-rush/shared";
import type { Order, OrderBook } from "./types.js";

export function createOrderBook(stockId: string): OrderBook {
  return { stockId, bids: [], asks: [] };
}

function insertSorted(orders: Order[], order: Order, compare: (a: Order, b: Order) => number): Order[] {
  const next = [...orders, order];
  next.sort(compare);
  return next;
}

/** Descending price, ascending time: best bid first. */
function compareBids(a: Order, b: Order): number {
  const byPrice = (b.price ?? 0) - (a.price ?? 0);
  return byPrice !== 0 ? byPrice : a.createdAt - b.createdAt;
}

/** Ascending price, ascending time: best ask first. */
function compareAsks(a: Order, b: Order): number {
  const byPrice = (a.price ?? 0) - (b.price ?? 0);
  return byPrice !== 0 ? byPrice : a.createdAt - b.createdAt;
}

export function insertResting(book: OrderBook, order: Order): OrderBook {
  if (order.side === "buy") {
    return { ...book, bids: insertSorted(book.bids, order, compareBids) };
  }
  return { ...book, asks: insertSorted(book.asks, order, compareAsks) };
}

export function removeOrder(book: OrderBook, orderId: string): OrderBook {
  return {
    ...book,
    bids: book.bids.filter((o) => o.id !== orderId),
    asks: book.asks.filter((o) => o.id !== orderId),
  };
}

export function replaceOrder(book: OrderBook, order: Order): OrderBook {
  return insertResting(removeOrder(book, order.id), order);
}

export function bestBid(book: OrderBook): Order | undefined {
  return book.bids[0];
}

export function bestAsk(book: OrderBook): Order | undefined {
  return book.asks[0];
}

export function findOrder(book: OrderBook, orderId: string): Order | undefined {
  return book.bids.find((o) => o.id === orderId) ?? book.asks.find((o) => o.id === orderId);
}

/** Totals one side of a book by price. The side is already sorted, so equal prices are adjacent. */
export function priceLevels(orders: Order[]): PriceLevel[] {
  const levels: PriceLevel[] = [];
  for (const order of orders) {
    const price = order.price ?? 0;
    const open = order.quantity - order.filledQuantity;
    const last = levels.at(-1);
    if (last?.price === price) last.quantity += open;
    else levels.push({ price, quantity: open });
  }
  return levels;
}

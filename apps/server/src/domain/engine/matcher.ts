import type { Order, OrderBook, Trade } from "./types.js";
import { MAX_ORDER_PRICE, MAX_ORDER_QUANTITY } from "../../config/constants.js";
import { findOrder, insertResting, removeOrder, replaceOrder } from "./orderBook.js";
import { selfCrossMessage } from "@trade-rush/shared";
import { OrderRejected } from "./rejection.js";

export interface MatchResult {
  book: OrderBook;
  trades: Trade[];
  /**
   * The resting (counterpart) order's state immediately after each trade in
   * `trades`, same index. Lets a caller persist/settle the other side of a
   * trade without re-deriving its entityId or post-trade status itself.
   */
  restingUpdates: Order[];
  order: Order;
}

function remaining(order: Order): number {
  return order.quantity - order.filledQuantity;
}

/** Positive, within range, and in whole paise so cash matches the database's 2 decimals. */
function isValidPrice(price: number | undefined): boolean {
  if (price === undefined || !(price > 0 && price <= MAX_ORDER_PRICE)) return false;
  return Math.abs(price * 100 - Math.round(price * 100)) < 1e-6;
}

export function assertValidOrder(order: Order): void {
  if (!Number.isInteger(order.quantity) || order.quantity <= 0 || order.quantity > MAX_ORDER_QUANTITY) {
    const max = MAX_ORDER_QUANTITY.toLocaleString("en-IN");
    throw new OrderRejected(`Enter a whole number of shares from 1 to ${max}.`);
  }
  if (order.type === "limit" && !isValidPrice(order.price)) {
    throw new OrderRejected("Enter a price above ₹0, with at most two decimals.");
  }
}

/** `worst`: the worst price a market order may trade at, if it has one. A limit order names its own. */
export function crosses(incoming: Pick<Order, "side" | "type" | "price">, opposite: Order, worst?: number): boolean {
  const limit = incoming.type === "market" ? worst : (incoming.price ?? 0);
  if (limit === undefined) return true;
  const oppositePrice = opposite.price ?? 0;
  return incoming.side === "buy" ? limit >= oppositePrice : limit <= oppositePrice;
}

/**
 * Refuses a limit order that would reach one of its sender's own resting orders in this book,
 * naming the one it would reach first. Left in, it would rest crossed against that order.
 */
export function assertNoSelfCross(book: OrderBook, incoming: Order): void {
  if (incoming.type === "market") return;
  // Each side is sorted best first, so the first own order is the first it would hit.
  const opposite = incoming.side === "buy" ? book.asks : book.bids;
  const own = opposite.find((order) => order.entityId === incoming.entityId);
  if (own && crosses(incoming, own)) {
    throw new OrderRejected(selfCrossMessage(own.price ?? 0));
  }
}

/**
 * Walks the opposite side in price-time priority order and returns the first
 * order that both crosses and belongs to a different entity. Orders from the
 * same entity as `incoming` are skipped (self-trade prevention) rather than
 * matched, and left resting untouched.
 */
function nextMatchableOpposite(restingOrders: Order[], incoming: Order, worst?: number): Order | undefined {
  for (const candidate of restingOrders) {
    if (!crosses(incoming, candidate, worst)) return undefined;
    if (candidate.entityId !== incoming.entityId) return candidate;
  }
  return undefined;
}

function statusFor(order: Order): "open" | "partial" | "filled" {
  if (order.filledQuantity >= order.quantity) return "filled";
  if (order.filledQuantity > 0) return "partial";
  return "open";
}

/**
 * Matches an incoming order against the resting book, price-time priority.
 * Trades execute at the resting order's price. A limit order's unfilled
 * remainder rests in the book; a market order's unfilled remainder, and
 * whatever it could only fill past the `worst` price, is cancelled.
 */
export function matchIncomingOrder(book: OrderBook, incoming: Order, now: number, worst?: number): MatchResult {
  assertValidOrder(incoming);

  let workingBook = book;
  let order: Order = { ...incoming };
  const trades: Trade[] = [];
  const restingUpdates: Order[] = [];
  let tradeIndex = 0;

  while (remaining(order) > 0) {
    const restingOrders = order.side === "buy" ? workingBook.asks : workingBook.bids;
    const opposite = nextMatchableOpposite(restingOrders, order, worst);
    if (!opposite) break;

    const tradeQuantity = Math.min(remaining(order), remaining(opposite));
    const tradePrice = opposite.price ?? 0;

    trades.push({
      id: `${order.id}-${opposite.id}-${tradeIndex}`,
      stockId: workingBook.stockId,
      buyOrderId: order.side === "buy" ? order.id : opposite.id,
      sellOrderId: order.side === "sell" ? order.id : opposite.id,
      price: tradePrice,
      quantity: tradeQuantity,
      executedAt: now,
    });
    tradeIndex += 1;

    order = { ...order, filledQuantity: order.filledQuantity + tradeQuantity };

    const updatedOpposite: Order = {
      ...opposite,
      filledQuantity: opposite.filledQuantity + tradeQuantity,
    };
    updatedOpposite.status = statusFor(updatedOpposite);
    restingUpdates.push(updatedOpposite);

    workingBook =
      updatedOpposite.status === "filled"
        ? removeOrder(workingBook, updatedOpposite.id)
        : replaceOrder(workingBook, updatedOpposite);
  }

  order.status = statusFor(order);

  if (order.status !== "filled") {
    if (order.type === "limit") {
      workingBook = insertResting(workingBook, order);
    } else {
      order.status = "cancelled";
    }
  }

  return { book: workingBook, trades, restingUpdates, order };
}

/** Cancels a resting order. Returns the unchanged book if the order isn't resting. */
export function cancelOrder(book: OrderBook, orderId: string): { book: OrderBook; order?: Order } {
  const existing = findOrder(book, orderId);
  if (!existing) return { book };

  const cancelled: Order = { ...existing, status: "cancelled" };
  return { book: removeOrder(book, orderId), order: cancelled };
}

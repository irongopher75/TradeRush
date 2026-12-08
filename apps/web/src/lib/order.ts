/** What the order ticket and its confirm step both need to know about an order. */
import type {
  BookSnapshot,
  Order,
  OrderSide,
  PortfolioSnapshot,
  PriceLevel,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import { estimateFill, toPaise, withoutOwn } from "./calc";
import { formatMoney, formatShares } from "./format";

export const OFFLINE = "You are offline. Ordering is paused until you reconnect.";
export const LOADING_PORTFOLIO = "Loading your portfolio.";

export const countShares = (quantity: number): string =>
  `${formatShares(quantity)} ${quantity === 1 ? "share" : "shares"}`;

/**
 * The offers an order on `side` could trade with now: this company's, without your own.
 * Null until this company's offers load. `ownOrders` may span every company.
 */
export function offersFor(
  book: BookSnapshot | null,
  ownOrders: Order[],
  stockId: string,
  side: OrderSide,
): PriceLevel[] | null {
  if (book?.stockId !== stockId) return null;
  const mine = ownOrders.filter((order) => order.stockId === stockId);
  return side === "buy" ? withoutOwn(book.asks, mine, "sell") : withoutOwn(book.bids, mine, "buy");
}

/** Why a market order cannot be placed against `offers`, if it cannot. */
export function noMarket(offers: PriceLevel[] | null, side: OrderSide): string | undefined {
  if (!offers) return "Loading offers.";
  if (offers.length > 0) return undefined;
  return `No ${side === "buy" ? "sell" : "buy"} offers yet. Place a limit order to be first.`;
}

/**
 * The shares and money an order stands for. A limit order counts every share at its own price,
 * which is the most a buy can pay and the least a sell can receive. A market order counts what
 * the offers would fill now.
 */
export function quoteOrder(order: SubmitOrderPayload, offers: PriceLevel[] | null) {
  if (order.type === "limit") {
    return { shares: order.quantity, total: toPaise(order.price! * order.quantity) };
  }
  const { filled, total } = estimateFill(offers ?? [], order.quantity);
  return { shares: filled, total };
}

/** Why what is free does not cover an order. */
export interface Shortfall {
  /** Safe to announce as an alert: it holds no figure that moves with the market. */
  message: string;
  /** The figures that do move, to be shown beside it. */
  figures?: string;
}

/**
 * The shortfall of an order, if it has one. The server counts cash and shares already promised to
 * open orders as spent, and so does this.
 */
export function shortfall(
  order: SubmitOrderPayload,
  total: number,
  portfolio: PortfolioSnapshot,
): Shortfall | undefined {
  if (order.side === "sell") {
    const free = portfolio.availableHoldings[order.stockId] ?? 0;
    if (order.quantity <= free) return undefined;
    return {
      message:
        free > 0
          ? `You can sell up to ${countShares(free)}.`
          : "You have no shares of this company free to sell.",
    };
  }
  if (total <= portfolio.availableCash) return undefined;
  const needed = formatMoney(total);
  const free = formatMoney(portfolio.availableCash);
  if (order.type === "limit") {
    return { message: `To buy this you need ${needed}, and you have ${free} free.` };
  }
  return {
    message: "You do not have enough cash free for this at the current offers.",
    figures: `You need about ${needed} and have ${free} free.`,
  };
}

/** What the order ticket and its confirm step both need to know about an order. */
import {
  BREAK_MESSAGE,
  floatCapMessage,
  roundRefusal,
  selfCrossMessage,
  shortLimitMessage,
  shortLockedSellMessage,
  type BookSnapshot,
  type GroupState,
  type Order,
  type OrderSide,
  type PortfolioSnapshot,
  type PriceLevel,
  type RiskSnapshot,
  type RoundBroadcast,
  type SubmitOrderPayload,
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
 * The part of a sell past the free holding, which is sold short, and the short allowance left after
 * it (below 0 when it is over). Undefined for a sell within the free holding, or a buy. `mark` is
 * what the server values a share at.
 */
export function shortSale(
  order: SubmitOrderPayload,
  portfolio: PortfolioSnapshot,
  mark: number,
): { shortQuantity: number; allowanceLeft: number } | undefined {
  if (order.side !== "sell") return undefined;
  const free = portfolio.availableHoldings[order.stockId] ?? 0;
  const shortQuantity = order.quantity - Math.max(0, free);
  if (shortQuantity <= 0) return undefined;
  return {
    shortQuantity,
    allowanceLeft: toPaise(portfolio.risk.shortAllowance - shortQuantity * mark),
  };
}

/**
 * The shortfall of an order, if it has one. The server counts cash and shares already promised to
 * open orders as spent, and so does this. A sell past the free holding is a short sale while
 * margin trading is on, judged at `mark` (null while it loads). While the round keeps short selling
 * locked (`shortLocked` set), the server's refusal of the sell is given, whatever the
 * margin switch says; it already names the free shares, so no figure goes beside it.
 */
export function shortfall(
  order: SubmitOrderPayload,
  total: number,
  portfolio: PortfolioSnapshot,
  mark: number | null,
  shortLocked?: string,
): Shortfall | undefined {
  if (order.side === "sell") {
    const free = portfolio.availableHoldings[order.stockId] ?? 0;
    if (order.quantity <= free) return undefined;
    const held =
      free > 0
        ? `You can sell up to ${countShares(free)}.`
        : "You have no shares of this company free to sell.";
    if (shortLocked) return { message: shortLockedSellMessage(free) };
    if (portfolio.risk.marginOn) {
      if (mark === null) return { message: "Loading the price." };
      const { allowanceLeft } = shortSale(order, portfolio, mark)!;
      return allowanceLeft < 0 ? { message: shortLimitMessage(portfolio.risk.shortAllowance) } : undefined;
    }
    return { message: held };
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

/**
 * The server's refusal of a limit order that would reach one of your own resting orders in this
 * company, if it would, naming the one it would reach first. `ownOrders` may span every company.
 */
export function selfCross(order: SubmitOrderPayload, ownOrders: Order[]): string | undefined {
  if (order.type !== "limit") return undefined;
  const reached = ownOrders
    .filter(({ stockId, side, price }) =>
      stockId === order.stockId && side !== order.side &&
      (order.side === "buy" ? price! <= order.price! : price! >= order.price!))
    .map(({ price }) => price!);
  if (reached.length === 0) return undefined;
  return selfCrossMessage(order.side === "buy" ? Math.min(...reached) : Math.max(...reached));
}

/** Why nobody may trade just now: the round is not running, or the market is on a break. Unknown counts as neither. */
export function tradingBlock(group?: GroupState, roundPhase?: RoundBroadcast["phase"]): string | undefined {
  return (roundPhase && roundRefusal(roundPhase)) ?? (group?.onBreak ? BREAK_MESSAGE : undefined);
}

/** The server's refusal of a buy past the float cap, if it is one. A stock absent from `buyRoom` has no limit. */
export function floatCap(order: SubmitOrderPayload, risk: RiskSnapshot): string | undefined {
  const room = risk.buyRoom[order.stockId];
  if (order.side !== "buy" || room === undefined || order.quantity <= room) return undefined;
  return floatCapMessage(order.quantity, room);
}

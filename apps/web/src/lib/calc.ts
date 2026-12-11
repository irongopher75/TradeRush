import type { Company, Order, OrderSide, Portfolio, PriceLevel } from "@trade-rush/shared";

/**
 * Money to the nearest paisa, never -0. Use it on every money sum or difference before comparing
 * or showing it.
 */
export const toPaise = (amount: number): number => Math.round(amount * 100) / 100 || 0;

/**
 * Cash plus every share at its current price, less the debt: a short (a negative holding) counts
 * as owed. `prices` must cover every company held.
 */
export function portfolioValue(portfolio: Portfolio, prices: Record<string, number>): number {
  const value = Object.entries(portfolio.holdings).reduce(
    (total, [stockId, quantity]) => total + quantity * (prices[stockId] ?? 0),
    portfolio.cash - portfolio.debt,
  );
  return toPaise(value);
}

export interface HoldingRow {
  stockId: string;
  name: string;
  quantity: number;
  averageCost: number;
  value: number;
  gain: number;
}

/** What is held, in the companies' order. `prices` must cover every company. */
export function holdingRows(
  portfolio: Portfolio,
  companies: Company[],
  prices: Record<string, number>,
): HoldingRow[] {
  return companies.flatMap(({ id, name }) => {
    const quantity = portfolio.holdings[id] ?? 0;
    if (!quantity) return [];
    const averageCost = portfolio.averageCost[id] ?? 0;
    const value = toPaise(quantity * prices[id]!);
    const gain = toPaise(value - quantity * averageCost);
    return [{ stockId: id, name, quantity, averageCost, value, gain }];
  });
}

/** The change from `before` to `now`, as a fraction of `before`. */
export function changeFrom(now: number, before: number): number {
  return (now - before) / before;
}

/**
 * The offers left once your own open orders are taken out, since you cannot trade with yourself.
 * `side` is the side of your orders that sit in `levels`; `own` must be for the same company.
 */
export function withoutOwn(levels: PriceLevel[], own: Order[], side: OrderSide): PriceLevel[] {
  const resting = own.filter((order) => order.side === side);
  return levels
    .map(({ price, quantity }) => ({
      price,
      quantity: resting
        .filter((order) => order.price === price)
        .reduce((left, order) => left - (order.quantity - order.filledQuantity), quantity),
    }))
    .filter((level) => level.quantity > 0);
}

/** What `quantity` shares would trade for against `levels`, which are ordered best first. */
export function estimateFill(
  levels: PriceLevel[],
  quantity: number,
): { filled: number; total: number } {
  let filled = 0;
  let total = 0;
  for (const level of levels) {
    const taken = Math.min(level.quantity, quantity - filled);
    filled += taken;
    total += taken * level.price;
  }
  return { filled, total: toPaise(total) };
}

export type Trend = "up" | "down" | "flat";

/** Which way a change points. Pass the change as it will be shown, so a shown zero reads flat. */
export const trendOf = (change: number): Trend =>
  change > 0 ? "up" : change < 0 ? "down" : "flat";

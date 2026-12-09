import { money } from "@trade-rush/shared";
import { roundMoney, type Entity } from "../entities/entity.js";
import { FeedRejected } from "./news.js";

/** Rupees per share: more than 0, whole paise, and at most the last price (which catches a typo). */
export function parsePerShare(value: unknown, lastPrice: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || roundMoney(value) !== value) {
    throw new FeedRejected("Pay an amount per share of at least ₹0.01, in whole paise.");
  }
  if (value > lastPrice) {
    throw new FeedRejected(`₹${money(value)} per share is more than the last price of ₹${money(lastPrice)}.`);
  }
  return value;
}

/** One holder's credit: the entity after it, the shares it was paid on, and the amount. */
export interface Credit {
  entity: Entity;
  quantity: number;
  amount: number;
}

/**
 * Credits every holder of the company `quantity x perShare`, rounded to paise as settlement is.
 * Every share held counts, those offered in open sell orders included. Only cash changes.
 */
export function planDividend(
  entities: Iterable<Entity>,
  stockId: string,
  perShare: number,
): { credits: Credit[]; shares: number; total: number } {
  const credits: Credit[] = [];
  let shares = 0;
  let total = 0;
  for (const entity of entities) {
    const quantity = entity.holdings[stockId] ?? 0;
    if (quantity <= 0) continue;
    const amount = roundMoney(quantity * perShare);
    credits.push({ entity: { ...entity, cash: roundMoney(entity.cash + amount) }, quantity, amount });
    shares += quantity;
    total = roundMoney(total + amount);
  }
  return { credits, shares, total };
}

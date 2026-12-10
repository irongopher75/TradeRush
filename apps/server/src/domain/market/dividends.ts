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

/** One holder's credit: the entity after it, the shares it was paid on, and the amount (negative for a short). */
export interface Credit {
  entity: Entity;
  quantity: number;
  amount: number;
}

/**
 * Credits every holder of the company `quantity x perShare`, rounded to paise as settlement is.
 * Every share held counts, those offered in open sell orders included. A short position pays the
 * dividend instead: `|quantity| x perShare` comes from its free cash (`freeCash`, so cash reserved for
 * resting buys stays), and what that does not cover is added to its debt. Cash is never negative.
 * `shares` and `total` count holders; `shorts` and `charged` (a positive sum) count short positions.
 */
export function planDividend(
  entities: Iterable<Entity>,
  stockId: string,
  perShare: number,
  freeCash: (entity: Entity) => number,
): { credits: Credit[]; shares: number; total: number; shorts: number; charged: number } {
  const credits: Credit[] = [];
  let shares = 0;
  let total = 0;
  let shorts = 0;
  let charged = 0;
  for (const entity of entities) {
    const quantity = entity.holdings[stockId] ?? 0;
    if (quantity > 0) {
      const amount = roundMoney(quantity * perShare);
      credits.push({ entity: { ...entity, cash: roundMoney(entity.cash + amount) }, quantity, amount });
      shares += quantity;
      total = roundMoney(total + amount);
    } else if (quantity < 0) {
      const charge = roundMoney(-quantity * perShare);
      const paid = roundMoney(Math.max(0, Math.min(charge, freeCash(entity), entity.cash)));
      const owed = roundMoney(charge - paid);
      credits.push({
        entity: { ...entity, cash: roundMoney(entity.cash - paid), debt: roundMoney(entity.debt + owed) },
        quantity,
        amount: -charge,
      });
      shorts += 1;
      charged = roundMoney(charged + charge);
    }
  }
  return { credits, shares, total, shorts, charged };
}

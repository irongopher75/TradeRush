import {
  BORROW_CLOSED,
  LOAN_LIMIT,
  MAINTENANCE_RATIO,
  MIN_LOAN,
  SHORT_LIMIT,
  minLoanMessage,
  money,
  shortLimitMessage,
} from "@trade-rush/shared";
import { OrderRejected } from "../engine/rejection.js";
import type { Order } from "../engine/types.js";
import { roundMoney, type Entity } from "../entities/entity.js";

/** What one share of a stock counts for: its mark for wealth and risk, its last trade for the bots and the breaker. */
export type PriceOf = (stockId: string) => number;

/** In paise: assets = cash + long value; liabilities = debt + short value. */
export interface Exposure {
  longValue: number;
  shortValue: number;
  assets: number;
  liabilities: number;
}

/** Whole paise as an integer, so ratio comparisons are exact. */
export const toPaise = (amount: number): number => Math.round(amount * 100);

export function exposure(entity: Entity, priceOf: PriceOf): Exposure {
  let longValue = 0;
  let shortValue = 0;
  for (const [stockId, quantity] of Object.entries(entity.holdings)) {
    if (quantity > 0) longValue += quantity * priceOf(stockId);
    else if (quantity < 0) shortValue -= quantity * priceOf(stockId);
  }
  longValue = roundMoney(longValue);
  shortValue = roundMoney(shortValue);
  return {
    longValue,
    shortValue,
    assets: roundMoney(entity.cash + longValue),
    liabilities: roundMoney(entity.debt + shortValue),
  };
}

/** Null when nothing is borrowed or short. */
export function marginRatio(entity: Entity, priceOf: PriceOf): number | null {
  const { assets, liabilities } = exposure(entity, priceOf);
  return liabilities === 0 ? null : assets / liabilities;
}

/** Strictly below the maintenance ratio, so exactly at it is not called. */
export function isCalled(entity: Entity, priceOf: PriceOf): boolean {
  const { assets, liabilities } = exposure(entity, priceOf);
  return liabilities > 0 && toPaise(assets) < MAINTENANCE_RATIO * toPaise(liabilities);
}

/** The value of every negative holding. Pass a free entity (`availableTo`) to count resting sells. */
export function shortExposure(available: Entity, priceOf: PriceOf): number {
  let value = 0;
  for (const [stockId, quantity] of Object.entries(available.holdings)) {
    if (quantity < 0) value -= quantity * priceOf(stockId);
  }
  return roundMoney(value);
}

export interface ShortPolicy {
  enabled: boolean;
  priceOf: PriceOf;
  /** SHORT_LIMIT when absent; a group's is multiplied by its members. */
  limit?: number;
}

export const NO_SHORTS: ShortPolicy = { enabled: false, priceOf: () => 0 };

/**
 * Called only when policy.enabled: refuses a sell whose resulting short exposure (resting sells
 * counted, as `available` is the entity after them) is over the policy's limit. A sell within the free
 * holding is never refused here.
 */
export function checkShort(available: Entity, order: Order, policy: ShortPolicy): void {
  if (order.side !== "sell") return;
  const after = (available.holdings[order.stockId] ?? 0) - (order.quantity - order.filledQuantity);
  if (after >= 0) return;
  const before = shortExposure(available, policy.priceOf);
  const resulting = shortExposure(
    { ...available, holdings: { ...available.holdings, [order.stockId]: after } },
    policy.priceOf,
  );
  const limit = policy.limit ?? SHORT_LIMIT;
  if (toPaise(resulting) > toPaise(limit)) {
    throw new OrderRejected(shortLimitMessage(Math.max(0, roundMoney(limit - before))));
  }
}

function parseAmount(amount: unknown): number {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || roundMoney(amount) !== amount) {
    throw new OrderRejected("Enter an amount above ₹0, in whole paise.");
  }
  return amount;
}

/** Returns the amount to borrow, keeping debt within `limit` (a group's is multiplied by its members). */
export function parseBorrow(amount: unknown, debt: number, marginOn: boolean, limit = LOAN_LIMIT): number {
  if (!marginOn) throw new OrderRejected(BORROW_CLOSED);
  const value = parseAmount(amount);
  if (toPaise(debt) + toPaise(value) > toPaise(limit)) {
    throw new OrderRejected(`You can borrow up to ₹${money(Math.max(0, roundMoney(limit - debt)))} more.`);
  }
  if (value < MIN_LOAN) throw new OrderRejected(minLoanMessage);
  return value;
}

/** Returns what will be repaid: the amount, capped at the debt and at free cash. Works with the switch off. */
export function parseRepay(amount: unknown, debt: number, freeCash: number): number {
  const value = parseAmount(amount);
  if (debt <= 0) throw new OrderRejected("You have no loan to repay.");
  if (freeCash < 0.01) throw new OrderRejected("You have no free cash to repay with.");
  return roundMoney(Math.min(value, debt, freeCash));
}

/** Each debtor's charge, rounded to paise, with the entity after it: only debt grows. */
export function planInterest(
  entities: Iterable<Entity>,
  rate: number,
): { charges: { entity: Entity; amount: number }[]; total: number } {
  const charges: { entity: Entity; amount: number }[] = [];
  let total = 0;
  for (const entity of entities) {
    if (entity.debt <= 0) continue;
    const amount = roundMoney(entity.debt * rate);
    if (amount <= 0) continue;
    charges.push({ entity: { ...entity, debt: roundMoney(entity.debt + amount) }, amount });
    total = roundMoney(total + amount);
  }
  return { charges, total };
}

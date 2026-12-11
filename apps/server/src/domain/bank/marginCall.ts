import { CALL_TARGET_RATIO } from "@trade-rush/shared";
import type { Order } from "../engine/types.js";
import type { Entity } from "../entities/entity.js";
import { exposure, toPaise, type PriceOf } from "./margin.js";

/**
 * The cash x that, paid off the liabilities, lifts (A - x) / (L - x) to the call target: rounded up
 * to the paisa, at most L, and 0 when already there. Worked in integer paise, so it is exact.
 */
export function repaymentNeeded(assets: number, liabilities: number): number {
  const a = toPaise(assets);
  const l = toPaise(liabilities);
  // The true value has a small denominator; the tolerance only absorbs float error in the division.
  const x = Math.ceil((CALL_TARGET_RATIO * l - a) / (CALL_TARGET_RATIO - 1) - 1e-6);
  return x > 0 ? Math.min(l, x) / 100 : 0;
}

export type CallStep =
  | { kind: "repay"; amount: number }
  | { kind: "cover"; stockId: string; budget: number; maxQuantity: number }
  | { kind: "sell"; stockId: string; quantity: number };

export interface CallInput {
  entity: Entity;
  /** Cash not reserved by the entity's resting buys. */
  freeCash: number;
  priceOf: PriceOf;
  /** Stocks a step cannot use now (halted, or no one to trade with). */
  skipped: ReadonlySet<string>;
}

/** The unskipped position with the largest value on the given side, if any. */
function largest(input: CallInput, side: "long" | "short"): { stockId: string; quantity: number; price: number } | null {
  let best: { stockId: string; quantity: number; price: number; value: number } | null = null;
  for (const [stockId, held] of Object.entries(input.entity.holdings)) {
    if ((side === "long" ? held <= 0 : held >= 0) || input.skipped.has(stockId)) continue;
    const quantity = Math.abs(held);
    const price = input.priceOf(stockId);
    const value = quantity * price;
    if (best === null || value > best.value) best = { stockId, quantity, price, value };
  }
  return best;
}

/**
 * The next thing a margin call does, or null when it is done or can do nothing more: repay debt from
 * free cash, then cover the largest short with free cash, then sell the largest long for cash.
 */
export function nextCallStep(input: CallInput): CallStep | null {
  const { entity, freeCash } = input;
  const { assets, liabilities } = exposure(entity, input.priceOf);
  if (liabilities === 0 || toPaise(assets) >= CALL_TARGET_RATIO * toPaise(liabilities)) return null;
  const need = repaymentNeeded(assets, liabilities);
  const hasCash = freeCash >= 0.01;
  if (hasCash && entity.debt > 0) {
    return { kind: "repay", amount: Math.min(need, toPaise(entity.debt) / 100, toPaise(freeCash) / 100) };
  }
  const short = largest(input, "short");
  if (hasCash && short) {
    return { kind: "cover", stockId: short.stockId, budget: Math.min(need, toPaise(freeCash) / 100), maxQuantity: short.quantity };
  }
  // Selling a long only helps if its proceeds can repay debt or cover a short.
  if (entity.debt <= 0 && !short) return null;
  const long = largest(input, "long");
  if (!long) return null;
  return { kind: "sell", stockId: long.stockId, quantity: Math.min(long.quantity, Math.ceil(toPaise(need) / toPaise(long.price))) };
}

/** Whole shares buyable from `asks` (best first, other entities' orders only) for at most `budget`, at most `max`. */
export function affordableQuantity(asks: Order[], budget: number, max: number): number {
  let left = toPaise(budget);
  let quantity = 0;
  for (const ask of asks) {
    if (quantity >= max) break;
    const price = toPaise(ask.price ?? 0);
    if (price <= 0) continue;
    const open = Math.min(ask.quantity - ask.filledQuantity, max - quantity);
    const take = Math.min(open, Math.floor(left / price));
    quantity += take;
    left -= take * price;
    if (take < open) break;
  }
  return quantity;
}

import type { Entity } from "./entity.js";
import type { Share } from "./merge.js";

/**
 * Divides a whole count by shares: each part floored on its absolute value, the remainder to the
 * largest share (the earliest on a tie), so the parts add back to the total exactly.
 */
function divide(total: number, shares: Share[]): number[] {
  const abs = Math.abs(total);
  const parts = shares.map((s) => Math.floor(abs * s.share));
  let largest = 0;
  shares.forEach((s, i) => {
    if (s.share > shares[largest]!.share) largest = i;
  });
  parts[largest]! += abs - parts.reduce((sum, p) => sum + p, 0);
  return parts.map((p) => Math.sign(total) * p);
}

/** Splits a group ledger into one ledger per member, in share order; cash and debt in whole paise. */
export function splitLedger(group: Entity, shares: Share[]): Entity[] {
  const cash = divide(Math.round(group.cash * 100), shares);
  const debt = divide(Math.round(group.debt * 100), shares);
  const held = Object.entries(group.holdings).map(([stockId, quantity]) => ({
    stockId,
    parts: divide(quantity, shares),
  }));
  return shares.map((s, i) => ({
    id: s.entityId,
    cash: cash[i]! / 100,
    debt: debt[i]! / 100,
    holdings: Object.fromEntries(held.map((h) => [h.stockId, h.parts[i]!])),
    averageCost: { ...group.averageCost },
  }));
}

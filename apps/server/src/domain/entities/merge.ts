import type { PriceOf } from "../bank/margin.js";
import type { Entity } from "./entity.js";

/** One member's fraction of a group's value; the shares of a group sum to 1. */
export interface Share {
  entityId: string;
  share: number;
}

const toPaise = (amount: number) => Math.round(amount * 100);

/**
 * Cash plus longs minus shorts minus debt, at the given prices, in whole paise: a value that is 0 in
 * paise but a hair above it in floating point would pass as worth something and get a negative share.
 */
export function netValue(entity: Entity, priceOf: PriceOf): number {
  let value = toPaise(entity.cash) - toPaise(entity.debt);
  for (const [stockId, quantity] of Object.entries(entity.holdings)) {
    value += toPaise(quantity * priceOf(stockId));
  }
  return value / 100;
}
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Average cost after netting: weighted when both sides lean the same way, else the surviving side's. */
function mergedAverage(a: Entity, b: Entity, stockId: string, net: number): number {
  if (net === 0) return 0;
  const qa = a.holdings[stockId] ?? 0;
  const qb = b.holdings[stockId] ?? 0;
  const avgA = a.averageCost[stockId] ?? 0;
  const avgB = b.averageCost[stockId] ?? 0;
  if (Math.sign(qa) === Math.sign(qb)) {
    return round4((Math.abs(qa) * avgA + Math.abs(qb) * avgB) / Math.abs(net));
  }
  return Math.sign(qa) === Math.sign(net) ? avgA : avgB;
}

/** The pooled ledger: cash and debt add, each stock's holding nets, nothing is created or lost. */
export function mergeLedgers(id: string, a: Entity, b: Entity): Entity {
  const holdings: Record<string, number> = {};
  const averageCost: Record<string, number> = {};
  for (const stockId of new Set([...Object.keys(a.holdings), ...Object.keys(b.holdings)])) {
    const net = (a.holdings[stockId] ?? 0) + (b.holdings[stockId] ?? 0);
    holdings[stockId] = net;
    averageCost[stockId] = mergedAverage(a, b, stockId, net);
  }
  return {
    id,
    cash: (toPaise(a.cash) + toPaise(b.cash)) / 100,
    debt: (toPaise(a.debt) + toPaise(b.debt)) / 100,
    holdings,
    averageCost,
  };
}

/**
 * Each member's share of the pooled value, side a's members first. A member's share of the new
 * group is their share of their side times that side's value, over the total of both values.
 */
export function mergeShares(a: Share[], aValue: number, b: Share[], bValue: number): Share[] {
  const total = aValue + bValue;
  if (!(aValue > 0) || !(bValue > 0)) {
    throw new Error(`Cannot merge sides with non-positive value: ${aValue}, ${bValue}`);
  }
  const weighted = [
    ...a.map((s) => ({ entityId: s.entityId, share: (s.share * aValue) / total })),
    ...b.map((s) => ({ entityId: s.entityId, share: (s.share * bValue) / total })),
  ];
  // The last member takes the rounding dust so the shares sum to 1.
  const head = weighted.slice(0, -1);
  const last = weighted[weighted.length - 1]!;
  last.share = 1 - head.reduce((sum, s) => sum + s.share, 0);
  return weighted;
}

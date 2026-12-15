import type { TeamRow } from "@trade-rush/shared";
import { marginRatio, toPaise, type PriceOf } from "../bank/margin.js";
import type { Entity } from "../entities/entity.js";

export interface Participant {
  id: string;
  name: string;
}

/**
 * Cash plus longs minus shorts minus debt, at the given prices, in whole paise: a value that is 0 in
 * paise but a hair above it in floating point must not pass as worth something.
 */
function netValue(entity: Entity, priceOf: PriceOf): number {
  let value = toPaise(entity.cash) - toPaise(entity.debt);
  for (const [stockId, quantity] of Object.entries(entity.holdings)) value += toPaise(quantity * priceOf(stockId));
  return value / 100;
}

/** One row per participant. Bots are not participants, so they never appear. Highest net value first, ties by name. */
export function teamRows(
  participants: Participant[],
  ledgerOf: (ledgerId: string) => Entity | undefined,
  priceOf: PriceOf,
  inCall: (ledgerId: string) => boolean,
): TeamRow[] {
  const rows: TeamRow[] = [];
  for (const { id, name } of participants) {
    const entity = ledgerOf(id);
    if (!entity) continue;
    rows.push({
      entityId: id,
      name,
      netValue: netValue(entity, priceOf),
      cash: entity.cash,
      debt: entity.debt,
      ratio: marginRatio(entity, priceOf),
      inCall: inCall(id),
    });
  }
  return rows.sort((a, b) => b.netValue - a.netValue || a.name.localeCompare(b.name));
}

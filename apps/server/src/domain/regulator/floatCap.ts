import { FLOAT_CAP, FLOAT_CAP_MIN } from "@trade-rush/shared";
import type { Order } from "../engine/types.js";
import { holdingOf, type Entity } from "../entities/entity.js";

/**
 * How many more shares of a stock `entity` may ask to buy: the cap (a quarter of the float, never
 * under 40) less what it holds and what its own open buys would add, never below 0. The float is the
 * net shares of the stock across every ledger. A short position counts negative, so covering it comes
 * first. `resting` may hold every open order; only this ledger's buys in this stock count.
 */
export function buyRoom(entity: Entity, all: Entity[], stockId: string, resting: Order[]): number {
  const float = all.reduce((sum, other) => sum + holdingOf(other, stockId), 0);
  const cap = Math.max(Math.floor(FLOAT_CAP * float), FLOAT_CAP_MIN);
  const openBuys = resting
    .filter((order) => order.entityId === entity.id && order.stockId === stockId && order.side === "buy")
    .reduce((sum, order) => sum + order.quantity - order.filledQuantity, 0);
  return Math.max(0, cap - holdingOf(entity, stockId) - openBuys);
}

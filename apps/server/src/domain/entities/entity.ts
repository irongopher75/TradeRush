import type { Order, Portfolio } from "@trade-rush/shared";

export type Entity = Portfolio;

/** Rounds to whole paise, the precision the database stores. */
export function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/** The entity minus the cash and shares its own resting orders have already committed. */
export function availableTo(entity: Entity, resting: Order[]): Entity {
  let cash = entity.cash;
  const holdings = { ...entity.holdings };
  for (const order of resting) {
    if (order.entityId !== entity.id) continue;
    const open = order.quantity - order.filledQuantity;
    if (order.side === "buy") {
      cash -= (order.price ?? 0) * open;
    } else {
      holdings[order.stockId] = (holdings[order.stockId] ?? 0) - open;
    }
  }
  return { ...entity, cash: roundMoney(cash), holdings };
}

export function createEntity(id: string, startingCash: number): Entity {
  return { id, cash: startingCash, holdings: {}, averageCost: {}, debt: 0 };
}

export function holdingOf(entity: Entity, stockId: string): number {
  return entity.holdings[stockId] ?? 0;
}

/** No margin until Phase 6: buying power is just cash on hand. */
export function buyingPower(entity: Entity): number {
  return entity.cash;
}

export function canAffordBuy(entity: Entity, cost: number): boolean {
  return cost <= buyingPower(entity);
}

/** Whether the holding covers the sale; a sell past it is a short sale, which only validation may allow. */
export function canAffordSell(entity: Entity, stockId: string, quantity: number): boolean {
  return holdingOf(entity, stockId) >= quantity;
}

function applyFill(
  entity: Entity,
  params: { stockId: string; side: "buy" | "sell"; price: number; quantity: number },
): Entity {
  const notional = params.price * params.quantity;
  const signedQuantity = params.side === "buy" ? params.quantity : -params.quantity;
  const signedCash = params.side === "buy" ? -notional : notional;
  const held = holdingOf(entity, params.stockId);
  const quantity = held + signedQuantity;
  // Average price of the position, long or short, 4 decimals as stored. Growing it (a buy when long,
  // a sell when short) re-weights; reducing keeps it; reaching 0 clears it; crossing 0 in one fill
  // starts the new side at the fill price.
  const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
  let average = entity.averageCost[params.stockId] ?? 0;
  if (quantity === 0) average = 0;
  else if (Math.sign(quantity) !== Math.sign(held)) average = round4(params.price);
  else if (Math.abs(quantity) > Math.abs(held)) {
    average = round4((Math.abs(held) * average + notional) / Math.abs(quantity));
  }
  return {
    ...entity,
    cash: roundMoney(entity.cash + signedCash),
    holdings: { ...entity.holdings, [params.stockId]: quantity },
    averageCost: { ...entity.averageCost, [params.stockId]: average },
  };
}

export interface Settlement {
  buyer: Entity;
  seller: Entity;
}

/**
 * Settles one trade between a buyer and a seller, all-or-nothing: either both entities update, or
 * the function throws and neither does. The buyer's cash is checked; the seller's holding is not,
 * as a sell past it is a short sale that order validation already allowed (or refused).
 */
export function settleTrade(
  buyer: Entity,
  seller: Entity,
  params: { stockId: string; price: number; quantity: number },
): Settlement {
  if (params.price <= 0 || params.quantity <= 0) {
    throw new Error(
      `Cannot settle trade with non-positive price/quantity: price ${params.price}, quantity ${params.quantity}`,
    );
  }
  const cost = roundMoney(params.price * params.quantity);
  if (!canAffordBuy(buyer, cost)) {
    throw new Error(`Entity ${buyer.id} cannot afford trade: cash ${buyer.cash} < cost ${cost}`);
  }
  return {
    buyer: applyFill(buyer, { ...params, side: "buy" }),
    seller: applyFill(seller, { ...params, side: "sell" }),
  };
}

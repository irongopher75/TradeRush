export interface Entity {
  id: string;
  cash: number;
  holdings: Record<string, number>;
  /** Margin loan balance. Always 0 until Phase 6 introduces margin. */
  debt: number;
}

export function createEntity(id: string, startingCash: number): Entity {
  return { id, cash: startingCash, holdings: {}, debt: 0 };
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

/** No short-selling until Phase 6: an entity can only sell what it holds. */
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
  return {
    ...entity,
    cash: entity.cash + signedCash,
    holdings: {
      ...entity.holdings,
      [params.stockId]: holdingOf(entity, params.stockId) + signedQuantity,
    },
  };
}

export interface Settlement {
  buyer: Entity;
  seller: Entity;
}

/**
 * Settles one trade between a buyer and a seller. Validates both sides
 * before touching either, so the settlement is all-or-nothing: either both
 * entities update, or the function throws and neither does.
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
  const cost = params.price * params.quantity;
  if (!canAffordBuy(buyer, cost)) {
    throw new Error(`Entity ${buyer.id} cannot afford trade: cash ${buyer.cash} < cost ${cost}`);
  }
  if (!canAffordSell(seller, params.stockId, params.quantity)) {
    throw new Error(
      `Entity ${seller.id} cannot sell ${params.quantity} of ${params.stockId}: holds ${holdingOf(seller, params.stockId)}`,
    );
  }
  return {
    buyer: applyFill(buyer, { ...params, side: "buy" }),
    seller: applyFill(seller, { ...params, side: "sell" }),
  };
}

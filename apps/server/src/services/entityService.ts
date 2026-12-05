import {
  canAffordBuy,
  canAffordSell,
  createEntity,
  settleTrade as settleTradeDomain,
  type Entity,
  type Settlement,
} from "../domain/entities/entity.js";
import type { Order, Trade } from "../domain/engine/types.js";

/**
 * In-memory entity store, the hot path per CLAUDE.md. Callers in
 * services/orderService.ts are responsible for writing changes through to
 * Postgres (db/repositories/entityRepo.ts) and for rehydrating this store
 * from the database on boot via `hydrate`.
 */
export class EntityService {
  private entities = new Map<string, Entity>();

  register(id: string, startingCash: number): Entity {
    const entity = createEntity(id, startingCash);
    this.entities.set(id, entity);
    return entity;
  }

  /** Loads an already-existing entity (e.g. from the database) into the in-memory store. */
  hydrate(entity: Entity): void {
    this.entities.set(entity.id, entity);
  }

  get(entityId: string): Entity {
    const entity = this.entities.get(entityId);
    if (!entity) {
      throw new Error(`Unknown entity: ${entityId}`);
    }
    return entity;
  }

  /**
   * Validates an order against the entity's buying power / holdings before
   * it reaches the matching engine. A limit order's cash check uses its own
   * price; a market buy order has no known price yet, so its cash isn't
   * pre-checked here — that needs a reference price, which lands with
   * margin in Phase 6.
   */
  validateOrder(order: Order): void {
    const entity = this.get(order.entityId);

    if (order.side === "sell") {
      if (!canAffordSell(entity, order.stockId, order.quantity)) {
        const held = entity.holdings[order.stockId] ?? 0;
        throw new Error(
          `Entity ${entity.id} cannot sell ${order.quantity} of ${order.stockId}: holds ${held}`,
        );
      }
      return;
    }

    if (order.type === "limit" && order.price !== undefined) {
      const cost = order.price * order.quantity;
      if (!canAffordBuy(entity, cost)) {
        throw new Error(`Entity ${entity.id} cannot afford order: cash ${entity.cash} < cost ${cost}`);
      }
    }
  }

  /** Settles a trade atomically: both entities update, or neither does. */
  settleTrade(trade: Trade, buyerEntityId: string, sellerEntityId: string): Settlement {
    if (buyerEntityId === sellerEntityId) {
      throw new Error(`Cannot settle a trade with the same entity on both sides: ${buyerEntityId}`);
    }

    const buyer = this.get(buyerEntityId);
    const seller = this.get(sellerEntityId);

    const settlement = settleTradeDomain(buyer, seller, {
      stockId: trade.stockId,
      price: trade.price,
      quantity: trade.quantity,
    });

    this.entities.set(buyerEntityId, settlement.buyer);
    this.entities.set(sellerEntityId, settlement.seller);
    return settlement;
  }
}

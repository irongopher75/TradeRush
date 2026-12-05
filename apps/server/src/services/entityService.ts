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
 * In-memory entity store, the hot path per CLAUDE.md. services/orderService.ts
 * is responsible for writing changes through to Postgres and for rehydrating
 * this store from the database on boot via `commit`/`hydrate`.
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
    this.commit([entity]);
  }

  /** Commits already-computed entity states into the live store. */
  commit(updated: Iterable<Entity>): void {
    for (const entity of updated) {
      this.entities.set(entity.id, entity);
    }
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

  /**
   * Computes a trade's settlement without touching the live store.
   * `overrides` lets a caller chain several trades together (e.g. the same
   * entity appearing twice across one incoming order's matches) before
   * committing any of them — so if a later step (a database write) fails,
   * the live store is untouched rather than partially updated.
   */
  planSettlement(
    trade: Trade,
    buyerEntityId: string,
    sellerEntityId: string,
    overrides?: ReadonlyMap<string, Entity>,
  ): Settlement {
    if (buyerEntityId === sellerEntityId) {
      throw new Error(`Cannot settle a trade with the same entity on both sides: ${buyerEntityId}`);
    }

    const buyer = overrides?.get(buyerEntityId) ?? this.get(buyerEntityId);
    const seller = overrides?.get(sellerEntityId) ?? this.get(sellerEntityId);

    return settleTradeDomain(buyer, seller, {
      stockId: trade.stockId,
      price: trade.price,
      quantity: trade.quantity,
    });
  }

  /** Settles a trade immediately: both entities update, or neither does. */
  settleTrade(trade: Trade, buyerEntityId: string, sellerEntityId: string): Settlement {
    const settlement = this.planSettlement(trade, buyerEntityId, sellerEntityId);
    this.commit([settlement.buyer, settlement.seller]);
    return settlement;
  }
}

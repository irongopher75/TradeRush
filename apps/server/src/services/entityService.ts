import { shortLockedSellMessage } from "@trade-rush/shared";
import {
  availableTo,
  canAffordBuy,
  canAffordSell,
  createEntity,
  roundMoney,
  settleTrade as settleTradeDomain,
  type Entity,
  type Settlement,
} from "../domain/entities/entity.js";
import type { Order, Trade } from "../domain/engine/types.js";
import { money, OrderRejected } from "../domain/engine/rejection.js";
import type { RoundGates } from "./roundService.js";
import { checkShort, NO_SHORTS, type ShortPolicy } from "../domain/bank/margin.js";

/**
 * In-memory entity store, the truth while the server runs. services/orderService.ts
 * commits settled changes here and queues them to be saved; the server fills this
 * store from the database on boot via `hydrate`.
 */
export class EntityService {
  private entities = new Map<string, Entity>();

  /** `gates` are the round's locks; absent means nothing is locked. */
  constructor(private gates?: RoundGates) {}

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

  /** Every entity held, hydrated from the database or registered since. */
  all(): Entity[] {
    return [...this.entities.values()];
  }

  get(entityId: string): Entity {
    const entity = this.entities.get(entityId);
    if (!entity) {
      throw new Error(`Unknown entity: ${entityId}`);
    }
    return entity;
  }

  /**
   * Validates an order against what the entity has not already committed to
   * its resting orders. A market buy has no known price yet, so its cost is
   * checked with `assertCanSpend` once it has been matched. A sell over the free holding is a short
   * sale: refused unless `short` is enabled, then held to the short limit.
   */
  validateOrder(order: Order, resting: Order[] = [], short: ShortPolicy = NO_SHORTS): void {
    if (order.side === "sell") {
      const available = availableTo(this.get(order.entityId), resting);
      // Selling past the free holding is a short sale; selling shares the team holds never reaches this.
      if (!canAffordSell(available, order.stockId, order.quantity)) this.checkShortingOpen(available, order.stockId);
      if (short.enabled) return checkShort(available, order, short);
      if (!canAffordSell(available, order.stockId, order.quantity)) {
        // A short holding (or one offered in full) leaves nothing free.
        const free = Math.max(0, available.holdings[order.stockId] ?? 0);
        const wanted = order.quantity.toLocaleString("en-IN");
        const noun = order.quantity === 1 ? "share" : "shares";
        throw new OrderRejected(
          `You cannot sell ${wanted} ${noun}: you have ${free.toLocaleString("en-IN")} free.`,
        );
      }
      return;
    }

    if (order.type === "limit" && order.price !== undefined) {
      this.assertCanSpend(order.entityId, order.price * order.quantity, resting);
    }
  }

  /** The round's short selling lock, reworded to say what the team can still sell. */
  private checkShortingOpen(available: Entity, stockId: string): void {
    try {
      this.gates?.check("shorting");
    } catch (error) {
      if (!(error instanceof OrderRejected)) throw error;
      throw new OrderRejected(shortLockedSellMessage(available.holdings[stockId] ?? 0));
    }
  }

  assertCanSpend(entityId: string, amount: number, resting: Order[]): void {
    const available = availableTo(this.get(entityId), resting);
    const cost = roundMoney(amount);
    if (!canAffordBuy(available, cost)) {
      throw new OrderRejected(
        `You cannot afford this order: ₹${money(cost)} needed, ₹${money(available.cash)} free.`,
      );
    }
  }

  /**
   * Computes a trade's settlement without touching the live store.
   * `overrides` lets a caller chain several trades together (e.g. the same
   * entity appearing twice across one incoming order's matches) before
   * committing any of them — so if a later step refuses the order, the live
   * store is untouched rather than partially updated.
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

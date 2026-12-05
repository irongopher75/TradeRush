import type { Prisma } from "@prisma/client";
import { createOrderBook, insertResting } from "../domain/engine/orderBook.js";
import { cancelOrder as cancelOrderDomain, matchIncomingOrder } from "../domain/engine/matcher.js";
import type { Order, OrderBook, Trade } from "../domain/engine/types.js";
import type { Entity } from "../domain/entities/entity.js";
import type { EntityService } from "./entityService.js";
import { prisma } from "../db/client.js";
import * as orderRepo from "../db/repositories/orderRepo.js";
import { buildTradeSettlementWrites } from "../db/repositories/tradeRepo.js";

export interface SettledTrade {
  trade: Trade;
  buyerEntityId: string;
  sellerEntityId: string;
}

export interface SubmitOrderResult {
  order: Order;
  trades: SettledTrade[];
}

/**
 * Orchestrates one stock's order book: validates against the entity ledger,
 * matches via the pure engine, then writes every trade through to Postgres
 * (CLAUDE.md's "in-memory hot path, written through on every trade"). The
 * only layer allowed to call both domain/ and db/.
 */
export class OrderService {
  private books = new Map<string, OrderBook>();

  constructor(private entities: EntityService) {}

  getBook(stockId: string): OrderBook {
    return this.books.get(stockId) ?? createOrderBook(stockId);
  }

  /** Rehydrates one stock's in-memory book from its resting orders in the database. */
  async rehydrate(stockId: string): Promise<void> {
    let book = createOrderBook(stockId);
    for (const order of await orderRepo.findResting(stockId)) {
      book = insertResting(book, order);
    }
    this.books.set(stockId, book);
  }

  /**
   * Matches and settles entirely in memory first, computing (but not yet
   * committing) every entity change, then writes the order plus every trade
   * it generated as ONE Postgres transaction. The in-memory book and ledger
   * are only updated after that transaction succeeds — so a database
   * failure midway through a multi-trade match leaves memory exactly as it
   * was, instead of ahead of what's actually durable.
   */
  async submitOrder(order: Order): Promise<SubmitOrderResult> {
    this.entities.validateOrder(order);

    const book = this.getBook(order.stockId);
    const restingSnapshot = new Map<string, Order>();
    for (const resting of [...book.bids, ...book.asks]) {
      restingSnapshot.set(resting.id, resting);
    }

    const result = matchIncomingOrder(book, order, Date.now());

    const workingEntities = new Map<string, Entity>();
    const settledTrades: SettledTrade[] = [];
    const dbWrites: Prisma.PrismaPromise<unknown>[] = [orderRepo.buildCreate(result.order)];

    for (const [index, trade] of result.trades.entries()) {
      const counterpartId = trade.buyOrderId === order.id ? trade.sellOrderId : trade.buyOrderId;
      const counterpartPre = restingSnapshot.get(counterpartId);
      if (!counterpartPre) {
        throw new Error(`No resting-order snapshot found for counterpart order ${counterpartId}`);
      }
      // The engine's restingUpdates array is index-aligned with trades.
      const counterpartPost = result.restingUpdates[index]!;

      const buyOrder = order.side === "buy" ? result.order : counterpartPost;
      const sellOrder = order.side === "sell" ? result.order : counterpartPost;
      const buyerEntityId = order.side === "buy" ? order.entityId : counterpartPre.entityId;
      const sellerEntityId = order.side === "sell" ? order.entityId : counterpartPre.entityId;

      const settlement = this.entities.planSettlement(trade, buyerEntityId, sellerEntityId, workingEntities);
      workingEntities.set(buyerEntityId, settlement.buyer);
      workingEntities.set(sellerEntityId, settlement.seller);

      dbWrites.push(
        ...buildTradeSettlementWrites({
          trade,
          buyerEntityId,
          sellerEntityId,
          buyOrder,
          sellOrder,
          buyer: settlement.buyer,
          seller: settlement.seller,
        }),
      );

      settledTrades.push({ trade, buyerEntityId, sellerEntityId });
    }

    await prisma.$transaction(dbWrites);

    this.books.set(order.stockId, result.book);
    this.entities.commit(workingEntities.values());

    return { order: result.order, trades: settledTrades };
  }

  async cancelOrder(stockId: string, orderId: string): Promise<Order | undefined> {
    const book = this.getBook(stockId);
    const { book: updatedBook, order } = cancelOrderDomain(book, orderId);
    if (order) {
      await orderRepo.updateFillState(order);
    }
    this.books.set(stockId, updatedBook);
    return order;
  }
}

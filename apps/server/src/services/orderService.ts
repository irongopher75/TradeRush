import { createOrderBook, insertResting } from "../domain/engine/orderBook.js";
import { cancelOrder as cancelOrderDomain, matchIncomingOrder } from "../domain/engine/matcher.js";
import type { Order, OrderBook, Trade } from "../domain/engine/types.js";
import type { EntityService } from "./entityService.js";
import * as orderRepo from "../db/repositories/orderRepo.js";
import { recordSettledTrade } from "../db/repositories/tradeRepo.js";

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
 * atomically (CLAUDE.md's "in-memory hot path, written through on every
 * trade"). The only layer allowed to call both domain/ and db/.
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

  async submitOrder(order: Order): Promise<SubmitOrderResult> {
    this.entities.validateOrder(order);

    const book = this.getBook(order.stockId);
    const restingSnapshot = new Map<string, Order>();
    for (const resting of [...book.bids, ...book.asks]) {
      restingSnapshot.set(resting.id, resting);
    }

    const result = matchIncomingOrder(book, order, Date.now());
    this.books.set(order.stockId, result.book);
    await orderRepo.create(result.order);

    const settledTrades: SettledTrade[] = [];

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

      const settlement = this.entities.settleTrade(trade, buyerEntityId, sellerEntityId);

      await recordSettledTrade({
        trade,
        buyerEntityId,
        sellerEntityId,
        buyOrder,
        sellOrder,
        buyer: settlement.buyer,
        seller: settlement.seller,
      });

      settledTrades.push({ trade, buyerEntityId, sellerEntityId });
    }

    return { order: result.order, trades: settledTrades };
  }

  async cancelOrder(stockId: string, orderId: string): Promise<Order | undefined> {
    const book = this.getBook(stockId);
    const { book: updatedBook, order } = cancelOrderDomain(book, orderId);
    this.books.set(stockId, updatedBook);
    if (order) {
      await orderRepo.updateFillState(order);
    }
    return order;
  }
}

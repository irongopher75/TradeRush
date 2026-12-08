import type { Prisma } from "@prisma/client";
import type { BookSnapshot, PortfolioSnapshot } from "@trade-rush/shared";
import { createOrderBook, insertResting, priceLevels } from "../domain/engine/orderBook.js";
import {
  assertNoSelfCross,
  assertValidOrder,
  cancelOrder as cancelOrderDomain,
  matchIncomingOrder,
} from "../domain/engine/matcher.js";
import type { Order, OrderBook, Trade } from "../domain/engine/types.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import { availableTo, type Entity } from "../domain/entities/entity.js";
import type { EntityService } from "./entityService.js";
import {
  ORDER_NOT_OPEN,
  ORDER_TOO_LATE,
  ORDER_TTL_MS,
  RECENT_TRADES_LIMIT,
} from "../config/constants.js";
import { prisma } from "../db/client.js";
import * as entityRepo from "../db/repositories/entityRepo.js";
import * as orderRepo from "../db/repositories/orderRepo.js";
import * as tradeRepo from "../db/repositories/tradeRepo.js";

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
 * Orchestrates the order books: validates against the entity ledger, matches
 * via the pure engine, then writes every trade through to Postgres
 * (CLAUDE.md's "in-memory hot path, written through on every trade"). The
 * only layer allowed to call both domain/ and db/.
 *
 * Submits and cancels run one at a time. Each reads memory, awaits the
 * database, then writes memory, and an entity's cash spans every stock, so
 * one queue for the whole market is what keeps that sequence consistent.
 */
export class OrderService {
  private books = new Map<string, OrderBook>();
  private trades = new Map<string, Trade[]>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private entities: EntityService,
    private isTradingOpen: () => boolean,
  ) {}

  getBook(stockId: string): OrderBook {
    return this.books.get(stockId) ?? createOrderBook(stockId);
  }

  /** The book as participants may see it. */
  snapshot(stockId: string): BookSnapshot {
    const { bids, asks } = this.getBook(stockId);
    return { stockId, bids: priceLevels(bids), asks: priceLevels(asks) };
  }

  /** Throws for an unknown entity. */
  portfolio(entityId: string): PortfolioSnapshot {
    const entity = this.entities.get(entityId);
    const { cash, holdings } = availableTo(entity, this.restingOrders());
    return { ...entity, availableCash: cash, availableHoldings: holdings };
  }

  recentTrades(stockId: string): Trade[] {
    return this.trades.get(stockId) ?? [];
  }

  openOrders(entityId: string): Order[] {
    return this.restingOrders().filter((order) => order.entityId === entityId);
  }

  /** Rehydrates one stock's book and recent trades from the database. */
  async rehydrate(stockId: string): Promise<void> {
    let book = createOrderBook(stockId);
    for (const order of await orderRepo.findResting(stockId)) {
      book = insertResting(book, order);
    }
    this.books.set(stockId, book);
    this.trades.set(stockId, await tradeRepo.findRecent(stockId, RECENT_TRADES_LIMIT));
  }

  /**
   * Call as the order is received. It is refused if its turn comes more than ORDER_TTL_MS later,
   * or after `expiresAt`, which can only bring that forward.
   */
  submitOrder(order: Order, expiresAt?: number): Promise<SubmitOrderResult> {
    const latest = Date.now() + ORDER_TTL_MS;
    const deadline = Number.isFinite(expiresAt) ? Math.min(expiresAt!, latest) : latest;
    return this.enqueue(async () => {
      // Ahead of any matching or writing: nothing of a late order may happen.
      if (Date.now() > deadline) throw new OrderRejected(ORDER_TOO_LATE);
      return this.execute(order);
    });
  }

  cancelOrder(stockId: string, orderId: string, entityId: string): Promise<Order> {
    return this.enqueue(async () => {
      const { book: updatedBook, order } = cancelOrderDomain(this.getBook(stockId), orderId);
      if (!order || order.entityId !== entityId) {
        throw new OrderRejected(ORDER_NOT_OPEN);
      }
      await orderRepo.buildFillUpdate(order);
      this.books.set(stockId, updatedBook);
      return order;
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private restingOrders(): Order[] {
    return [...this.books.values()].flatMap((book) => [...book.bids, ...book.asks]);
  }

  /**
   * Matches and settles entirely in memory first, computing (but not yet
   * committing) every entity change, then writes the order plus every trade
   * it generated as ONE Postgres transaction. The in-memory book and ledger
   * are only updated after that transaction succeeds — so a database
   * failure midway through a multi-trade match leaves memory exactly as it
   * was, instead of ahead of what's actually durable.
   */
  private async execute(order: Order): Promise<SubmitOrderResult> {
    if (!this.isTradingOpen()) throw new OrderRejected("Trading has not started yet.");
    // Ahead of the funds check, so bad input is reported as bad input.
    assertValidOrder(order);
    const resting = this.restingOrders();
    this.entities.validateOrder(order, resting);
    // After the funds check: cancelling the named order frees nothing this one needs.
    assertNoSelfCross(this.getBook(order.stockId), order);

    const result = matchIncomingOrder(this.getBook(order.stockId), order, Date.now());
    if (order.side === "buy") {
      const spent = result.trades.reduce((sum, trade) => sum + trade.price * trade.quantity, 0);
      this.entities.assertCanSpend(order.entityId, spent, resting);
    }

    const workingEntities = new Map<string, Entity>();
    const settledTrades: SettledTrade[] = [];
    const dbWrites: Prisma.PrismaPromise<unknown>[] = [orderRepo.buildCreate(result.order)];

    for (const [index, trade] of result.trades.entries()) {
      // The engine's restingUpdates array is index-aligned with trades.
      const counterpart = result.restingUpdates[index]!;
      const buyerEntityId = order.side === "buy" ? order.entityId : counterpart.entityId;
      const sellerEntityId = order.side === "sell" ? order.entityId : counterpart.entityId;

      const settlement = this.entities.planSettlement(trade, buyerEntityId, sellerEntityId, workingEntities);
      workingEntities.set(buyerEntityId, settlement.buyer);
      workingEntities.set(sellerEntityId, settlement.seller);

      dbWrites.push(
        tradeRepo.buildCreate(trade, buyerEntityId, sellerEntityId),
        orderRepo.buildFillUpdate(counterpart),
      );
      settledTrades.push({ trade, buyerEntityId, sellerEntityId });
    }

    for (const entity of workingEntities.values()) {
      dbWrites.push(...entityRepo.buildSave(entity, order.stockId));
    }

    await prisma.$transaction(dbWrites);

    this.books.set(order.stockId, result.book);
    this.entities.commit(workingEntities.values());
    this.trades.set(
      order.stockId,
      [...this.recentTrades(order.stockId), ...result.trades].slice(-RECENT_TRADES_LIMIT),
    );

    return { order: result.order, trades: settledTrades };
  }
}

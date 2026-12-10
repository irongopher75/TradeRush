import type { BookSnapshot, PortfolioSnapshot, RiskSnapshot } from "@trade-rush/shared";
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
import { LOAN_LIMIT, ORDER_NOT_OPEN, RECENT_TRADES_LIMIT, SHORT_LIMIT } from "../config/constants.js";
import * as orderRepo from "../db/repositories/orderRepo.js";
import * as saveWrite from "../db/repositories/saveWrite.js";
import * as tradeRepo from "../db/repositories/tradeRepo.js";
import { WriteQueue } from "./writeQueue.js";

/** The risk of an entity while margin trading is off and nothing is borrowed or short. */
export const NO_MARGIN_RISK: RiskSnapshot = {
  marginOn: false,
  ratio: null,
  loanLimit: LOAN_LIMIT,
  borrowable: 0,
  shortLimit: SHORT_LIMIT,
  shortAllowance: 0,
  inCall: false,
};

/** What the write queue counts unsaved writes by: one entity's position in one stock. */
const savingKey = (entityId: string, stockId: string) => `${entityId}:${stockId}`;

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
 * via the pure engine and settles, all in memory, then hands one write per
 * order to the write queue and answers without waiting for it. Memory is the
 * truth while the server runs; the queue saves it in order just after
 * (owner's decision, replacing CLAUDE.md's write-through). The only layer
 * allowed to call both domain/ and db/.
 *
 * Submits and cancels never wait on anything, so each runs whole before the
 * next starts.
 */
export class OrderService {
  private books = new Map<string, OrderBook>();
  private trades = new Map<string, Trade[]>();

  constructor(
    private entities: EntityService,
    private isTradingOpen: () => boolean,
    private writes = new WriteQueue<saveWrite.Write>(saveWrite.save),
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
    const saving: Record<string, number> = {};
    for (const stockId of this.books.keys()) {
      const waitMs = this.writes.waitMs(savingKey(entityId, stockId));
      if (waitMs > 0) saving[stockId] = waitMs;
    }
    return { ...entity, availableCash: cash, availableHoldings: holdings, saving, risk: NO_MARGIN_RISK };
  }

  /** Called with an entity once a stock of theirs has nothing left unsaved. */
  onSaved(listener: (entityId: string) => void): void {
    this.writes.onSaved = (key) => listener(key.slice(0, key.lastIndexOf(":")));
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

  /** Resolves once every accepted order and cancel so far is saved. */
  flush(): Promise<void> {
    return this.writes.flush();
  }

  /** Executed in turn however long it waited, even if its sender has gone. */
  async submitOrder(order: Order): Promise<SubmitOrderResult> {
    return this.execute(order);
  }

  async cancelOrder(stockId: string, orderId: string, entityId: string): Promise<Order> {
    const { book: updatedBook, order } = cancelOrderDomain(this.getBook(stockId), orderId);
    if (!order || order.entityId !== entityId) {
      throw new OrderRejected(ORDER_NOT_OPEN);
    }
    this.books.set(stockId, updatedBook);
    this.writes.push({ cancelled: order }, [savingKey(entityId, stockId)]);
    return order;
  }

  private restingOrders(): Order[] {
    return [...this.books.values()].flatMap((book) => [...book.bids, ...book.asks]);
  }

  /**
   * Matches and settles entirely in memory, computing every entity change
   * before committing any, so a refusal part way leaves memory as it was.
   * Then commits memory and queues the order and its trades as one write.
   */
  private execute(order: Order): SubmitOrderResult {
    if (!this.isTradingOpen()) throw new OrderRejected("Trading has not started yet.");
    // Its write could never be saved, and would hold up every write behind it.
    if (!this.books.has(order.stockId)) throw new OrderRejected("No such company.");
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

    for (const [index, trade] of result.trades.entries()) {
      // The engine's restingUpdates array is index-aligned with trades.
      const counterpart = result.restingUpdates[index]!;
      const buyerEntityId = order.side === "buy" ? order.entityId : counterpart.entityId;
      const sellerEntityId = order.side === "sell" ? order.entityId : counterpart.entityId;

      const settlement = this.entities.planSettlement(trade, buyerEntityId, sellerEntityId, workingEntities);
      workingEntities.set(buyerEntityId, settlement.buyer);
      workingEntities.set(sellerEntityId, settlement.seller);
      settledTrades.push({ trade, buyerEntityId, sellerEntityId });
    }

    this.books.set(order.stockId, result.book);
    this.entities.commit(workingEntities.values());
    this.trades.set(
      order.stockId,
      [...this.recentTrades(order.stockId), ...result.trades].slice(-RECENT_TRADES_LIMIT),
    );
    // The sender and everyone filled against: each now holds something unsaved in this stock.
    const keys = [order.entityId, ...workingEntities.keys()].map((id) => savingKey(id, order.stockId));
    this.writes.push({
      placed: {
        order: result.order,
        fills: settledTrades,
        // Distinct: a resting order is only left part filled once the incoming one is used up.
        counterparts: result.restingUpdates,
        entities: [...workingEntities.values()],
      },
    }, keys);

    return { order: result.order, trades: settledTrades };
  }
}

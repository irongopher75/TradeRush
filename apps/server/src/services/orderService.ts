import {
  floatCapMessage,
  priceBandMessage,
  type BookSnapshot,
  type OrderSide,
  type PortfolioSnapshot,
  type PriceBand,
  type RiskSnapshot,
} from "@trade-rush/shared";
import { createOrderBook, insertResting, priceLevels } from "../domain/engine/orderBook.js";
import {
  assertNoSelfCross,
  assertValidOrder,
  cancelOrder as cancelOrderDomain,
  crosses,
  matchIncomingOrder,
} from "../domain/engine/matcher.js";
import type { Order, OrderBook, Trade } from "../domain/engine/types.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import { availableTo, type Entity } from "../domain/entities/entity.js";
import { NO_SHORTS, type ShortPolicy } from "../domain/bank/margin.js";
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
  buyRoom: {},
};

/** The rules an order must pass that live outside the ledger: halts, the short policy, and risk. */
export interface OrderRules {
  /** Throws OrderRejected while the stock is halted. */
  assertTradable(stockId: string): void;
  shortPolicy(entityId: string): ShortPolicy;
  risk(entity: Entity, resting: Order[]): RiskSnapshot;
  /** How many more shares of the stock this ledger may ask to buy under the float cap; null for no cap. */
  buyRoom(entityId: string, stockId: string, resting: Order[]): number | null;
  /** The prices an order in the stock may name or trade at now; absent for no limit. */
  priceBand?(stockId: string): PriceBand;
}

/** Never halted, no short sales, no margin: Phase 5 behaviour. */
export const OPEN_RULES: OrderRules = {
  assertTradable: () => undefined,
  shortPolicy: () => NO_SHORTS,
  risk: () => NO_MARGIN_RISK,
  buyRoom: () => null,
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
 * (owner's decision, replacing the original write-through plan). The only layer
 * allowed to call both domain/ and db/.
 *
 * Submits and cancels never wait on anything, so each runs whole before the
 * next starts.
 */
export class OrderService {
  private books = new Map<string, OrderBook>();
  private trades = new Map<string, Trade[]>();
  private executed: ((result: SubmitOrderResult) => void)[] = [];
  private cancelled: ((order: Order) => void)[] = [];

  constructor(
    private entities: EntityService,
    private isTradingOpen: () => boolean,
    private writes = new WriteQueue<saveWrite.Write>(saveWrite.save),
    private rules: OrderRules = OPEN_RULES,
  ) {}

  getBook(stockId: string): OrderBook {
    return this.books.get(stockId) ?? createOrderBook(stockId);
  }

  hasStock(stockId: string): boolean {
    return this.books.has(stockId);
  }

  /** The book as participants may see it. */
  snapshot(stockId: string): BookSnapshot {
    const { bids, asks } = this.getBook(stockId);
    return { stockId, bids: priceLevels(bids), asks: priceLevels(asks) };
  }

  /** Throws for an unknown entity. */
  portfolio(entityId: string): PortfolioSnapshot {
    const entity = this.entities.get(entityId);
    const resting = this.resting();
    const { cash, holdings } = availableTo(entity, resting);
    const saving: Record<string, number> = {};
    for (const stockId of this.books.keys()) {
      const waitMs = this.writes.waitMs(savingKey(entityId, stockId));
      if (waitMs > 0) saving[stockId] = waitMs;
    }
    return { ...entity, availableCash: cash, availableHoldings: holdings, saving, risk: this.rules.risk(entity, resting) };
  }

  /**
   * Called at the end of every accepted order, whoever sent it (a team, a margin call, a bot), after
   * memory is committed and the write pushed. Synchronous, inside `place`.
   */
  onExecuted(listener: (result: SubmitOrderResult) => void): void {
    this.executed.push(listener);
  }

  /** Called at the end of every cancel, as `onExecuted`. */
  onCancelled(listener: (order: Order) => void): void {
    this.cancelled.push(listener);
  }

  /** Called with an entity once a stock of theirs has nothing left unsaved. */
  onSaved(listener: (entityId: string) => void): void {
    this.writes.onSaved = (key) => listener(key.slice(0, key.lastIndexOf(":")));
  }

  recentTrades(stockId: string): Trade[] {
    return this.trades.get(stockId) ?? [];
  }

  openOrders(entityId: string): Order[] {
    return this.resting().filter((order) => order.entityId === entityId);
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

  /** A restart: the stock's recent trades, and so its price, as they stood then. */
  restoreTrades(stockId: string, trades: Trade[]): void {
    this.trades.set(stockId, trades);
  }

  /** Resolves once every accepted order and cancel so far is saved. */
  flush(): Promise<void> {
    return this.writes.flush();
  }

  /** Executed in turn however long it waited, even if its sender has gone. */
  async submitOrder(order: Order): Promise<SubmitOrderResult> {
    return this.place(order);
  }

  async cancelOrder(stockId: string, orderId: string, entityId: string): Promise<Order> {
    return this.cancel(stockId, orderId, entityId);
  }

  /** Synchronous, as `place`. Allowed while the stock is halted or the market closed. */
  cancel(stockId: string, orderId: string, entityId: string): Order {
    const { book: updatedBook, order } = cancelOrderDomain(this.getBook(stockId), orderId);
    if (!order || order.entityId !== entityId) {
      throw new OrderRejected(ORDER_NOT_OPEN);
    }
    this.books.set(stockId, updatedBook);
    this.writes.push({ cancelled: order }, [savingKey(entityId, stockId)]);
    notify(this.cancelled, order);
    return order;
  }

  /** Throws OrderRejected unless a new order in this stock could be accepted now: open, known, not halted. */
  /** A restart: nothing is left resting. */
  cancelAll(): void {
    for (const { stockId, id, entityId } of this.resting()) this.cancel(stockId, id, entityId);
  }

  assertTradable(stockId: string): void {
    if (!this.isTradingOpen()) throw new OrderRejected("Trading has not started yet.");
    // Its write could never be saved, and would hold up every write behind it.
    if (!this.hasStock(stockId)) throw new OrderRejected("No such company.");
    this.rules.assertTradable(stockId);
  }

  /** The resting orders a market order on `side` could trade with now, best first: those inside the price band. */
  reachable(stockId: string, side: OrderSide): Order[] {
    const { asks, bids } = this.getBook(stockId);
    const worst = this.worstPrice(stockId, side);
    return (side === "buy" ? asks : bids).filter((order) => crosses({ side, type: "market" }, order, worst));
  }

  private worstPrice(stockId: string, side: OrderSide): number | undefined {
    const band = this.rules.priceBand?.(stockId);
    return side === "buy" ? band?.max : band?.min;
  }

  /** Every resting order in every book. */
  resting(): Order[] {
    return [...this.books.values()].flatMap((book) => [...book.bids, ...book.asks]);
  }

  /**
   * Matches and settles entirely in memory, computing every entity change
   * before committing any, so a refusal part way leaves memory as it was.
   * Then commits memory and queues the order and its trades as one write.
   * Synchronous, so it runs whole between any two other changes to the ledger.
   */
  place(order: Order): SubmitOrderResult {
    this.assertTradable(order.stockId);
    // Ahead of the funds check, so bad input is reported as bad input.
    assertValidOrder(order);
    const band = this.rules.priceBand?.(order.stockId);
    if (band && order.type === "limit" && (order.price! < band.min || order.price! > band.max)) {
      throw new OrderRejected(priceBandMessage(band));
    }
    const resting = this.resting();
    if (order.side === "buy") {
      const room = this.rules.buyRoom(order.entityId, order.stockId, resting);
      if (room !== null && order.quantity > room) throw new OrderRejected(floatCapMessage(order.quantity, room));
    }
    this.entities.validateOrder(order, resting, this.rules.shortPolicy(order.entityId));
    // After the funds check: cancelling the named order frees nothing this one needs.
    assertNoSelfCross(this.getBook(order.stockId), order);

    const result = matchIncomingOrder(
      this.getBook(order.stockId),
      order,
      Date.now(),
      this.worstPrice(order.stockId, order.side),
    );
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

    const placed = { order: result.order, trades: settledTrades };
    notify(this.executed, placed);
    return placed;
  }
}

/** Memory is already changed, so a listener's failure is logged and never reaches the sender or the rest. */
function notify<T>(listeners: ((value: T) => void)[], value: T): void {
  for (const listener of listeners) {
    try {
      listener(value);
    } catch (error) {
      console.error("An order listener failed:", error);
    }
  }
}

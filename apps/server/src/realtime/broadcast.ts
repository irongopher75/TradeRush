import { entityRoom, stockRoom } from "../ws/rooms.js";
import type { MarketServer } from "../ws/types.js";
import type { OrderService, SubmitOrderResult } from "../services/orderService.js";
import type { Order, Trade } from "../domain/engine/types.js";
import type { FeedItem, MarginCallNotice } from "@trade-rush/shared";

export function broadcastBookUpdate(io: MarketServer, orders: OrderService, stockId: string): void {
  io.to(stockRoom(stockId)).emit("book:update", orders.snapshot(stockId));
}

/** An entity's cash, holdings, and open orders. */
export function broadcastEntityUpdate(
  io: MarketServer,
  orders: OrderService,
  entityId: string,
): void {
  io.to(entityRoom(entityId)).emit("portfolio:update", orders.portfolio(entityId));
  io.to(entityRoom(entityId)).emit("orders:open", orders.openOrders(entityId));
}

export function broadcastTrade(io: MarketServer, trade: Trade): void {
  io.to(stockRoom(trade.stockId)).emit("trade:executed", trade);
}

/** Any accepted order, whoever sent it: the book, each trade, and every entity it touched. */
export function broadcastExecuted(io: MarketServer, orders: OrderService, { order, trades }: SubmitOrderResult): void {
  broadcastBookUpdate(io, orders, order.stockId);
  const affected = new Set([order.entityId]);
  for (const { trade, buyerEntityId, sellerEntityId } of trades) {
    broadcastTrade(io, trade);
    affected.add(buyerEntityId).add(sellerEntityId);
  }
  affected.forEach((id) => broadcastEntityUpdate(io, orders, id));
}

export function broadcastCancelled(io: MarketServer, orders: OrderService, order: Order): void {
  broadcastBookUpdate(io, orders, order.stockId);
  broadcastEntityUpdate(io, orders, order.entityId);
}

/** To the called team only: what was done, then its portfolio after it. */
export function broadcastMarginCall(io: MarketServer, orders: OrderService, entityId: string, notice: MarginCallNotice): void {
  io.to(entityRoom(entityId)).emit("margin:call", notice);
  broadcastEntityUpdate(io, orders, entityId);
}

export function broadcastMarketStatus(io: MarketServer, tradingOpen: boolean): void {
  io.emit("market:status", { tradingOpen });
}

/** To every connected socket, participants and organizers alike. */
export function broadcastFeedItem(io: MarketServer, item: FeedItem): void {
  io.emit("feed:item", item);
}

/** Each credited holder: a one-time receipt, then their portfolio with the new cash. */
export function broadcastDividend(
  io: MarketServer,
  orders: OrderService,
  itemId: string,
  stockId: string,
  credits: { entityId: string; amount: number }[],
): void {
  for (const { entityId, amount } of credits) {
    io.to(entityRoom(entityId)).emit("dividend:received", { itemId, stockId, amount });
    io.to(entityRoom(entityId)).emit("portfolio:update", orders.portfolio(entityId));
  }
}

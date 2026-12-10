import { entityRoom, stockRoom } from "../ws/rooms.js";
import type { MarketServer } from "../ws/types.js";
import type { OrderService } from "../services/orderService.js";
import type { Trade } from "../domain/engine/types.js";
import type { FeedItem } from "@trade-rush/shared";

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

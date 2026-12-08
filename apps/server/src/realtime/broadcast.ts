import { entityRoom, stockRoom } from "../ws/rooms.js";
import type { MarketServer } from "../ws/types.js";
import type { OrderService } from "../services/orderService.js";
import type { Trade } from "../domain/engine/types.js";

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
  io.emit("market:status", { tradingOpen, serverTime: Date.now() });
}

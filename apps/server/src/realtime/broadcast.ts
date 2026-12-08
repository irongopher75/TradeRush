import { entityRoom, stockRoom } from "../ws/rooms.js";
import type { MarketServer } from "../ws/types.js";
import type { OrderService } from "../services/orderService.js";
import type { EntityService } from "../services/entityService.js";
import type { Trade } from "../domain/engine/types.js";

export function broadcastBookUpdate(io: MarketServer, orders: OrderService, stockId: string): void {
  io.to(stockRoom(stockId)).emit("book:update", orders.getBook(stockId));
}

/** An entity's cash, holdings, and open orders. */
export function broadcastEntityUpdate(
  io: MarketServer,
  deps: { orders: OrderService; entities: EntityService },
  entityId: string,
): void {
  io.to(entityRoom(entityId)).emit("portfolio:update", deps.entities.get(entityId));
  io.to(entityRoom(entityId)).emit("orders:open", deps.orders.openOrders(entityId));
}

export function broadcastTrade(io: MarketServer, trade: Trade): void {
  io.to(stockRoom(trade.stockId)).emit("trade:executed", trade);
}

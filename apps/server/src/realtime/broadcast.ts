import type { Server } from "socket.io";
import { entityRoom, stockRoom } from "../ws/rooms.js";
import type { OrderService } from "../services/orderService.js";
import type { EntityService } from "../services/entityService.js";
import type { Trade } from "../domain/engine/types.js";

export function broadcastBookUpdate(io: Server, orders: OrderService, stockId: string): void {
  const book = orders.getBook(stockId);
  io.to(stockRoom(stockId)).emit("book:update", { stockId, bids: book.bids, asks: book.asks });
}

export function broadcastPortfolioUpdate(io: Server, entities: EntityService, entityId: string): void {
  io.to(entityRoom(entityId)).emit("portfolio:update", entities.get(entityId));
}

export function broadcastTrade(io: Server, trade: Trade): void {
  io.to(stockRoom(trade.stockId)).emit("trade:executed", trade);
}

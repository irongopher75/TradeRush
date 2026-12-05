import { randomUUID } from "node:crypto";
import type { Server, Socket } from "socket.io";
import type { OrderService } from "../../services/orderService.js";
import type { EntityService } from "../../services/entityService.js";
import type { Order, OrderSide, OrderType } from "../../domain/engine/types.js";
import { broadcastBookUpdate, broadcastPortfolioUpdate, broadcastTrade } from "../../realtime/broadcast.js";

interface SubmitOrderPayload {
  stockId: string;
  side: OrderSide;
  type: OrderType;
  price?: number;
  quantity: number;
}

interface CancelOrderPayload {
  stockId: string;
  orderId: string;
}

type Ack = (response: { ok: true; order?: Order } | { ok: false; error: string }) => void;

export function registerOrderHandlers(
  io: Server,
  socket: Socket,
  deps: { orders: OrderService; entities: EntityService },
): void {
  socket.on("order:submit", async (payload: SubmitOrderPayload, ack?: Ack) => {
    const entityId = socket.data.entityId as string | undefined;
    if (!entityId) {
      ack?.({ ok: false, error: "This connection isn't bound to an entity." });
      return;
    }

    const order: Order = {
      id: randomUUID(),
      entityId,
      stockId: payload.stockId,
      side: payload.side,
      type: payload.type,
      price: payload.price,
      quantity: payload.quantity,
      filledQuantity: 0,
      status: "open",
      createdAt: Date.now(),
    };

    try {
      const result = await deps.orders.submitOrder(order);
      ack?.({ ok: true, order: result.order });

      broadcastBookUpdate(io, deps.orders, order.stockId);
      for (const { trade, buyerEntityId, sellerEntityId } of result.trades) {
        broadcastTrade(io, trade);
        broadcastPortfolioUpdate(io, deps.entities, buyerEntityId);
        broadcastPortfolioUpdate(io, deps.entities, sellerEntityId);
      }
    } catch (error) {
      ack?.({ ok: false, error: error instanceof Error ? error.message : "Order rejected." });
    }
  });

  socket.on("order:cancel", async (payload: CancelOrderPayload, ack?: Ack) => {
    try {
      const cancelled = await deps.orders.cancelOrder(payload.stockId, payload.orderId);
      ack?.({ ok: true, order: cancelled });
      if (cancelled) {
        broadcastBookUpdate(io, deps.orders, payload.stockId);
      }
    } catch (error) {
      ack?.({ ok: false, error: error instanceof Error ? error.message : "Cancel failed." });
    }
  });
}

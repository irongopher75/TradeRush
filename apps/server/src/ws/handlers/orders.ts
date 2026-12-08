import { randomUUID } from "node:crypto";
import type { CancelOrderPayload, OrderAck, SubmitOrderPayload } from "@trade-rush/shared";
import type { OrderService } from "../../services/orderService.js";
import type { EntityService } from "../../services/entityService.js";
import type { Order } from "../../domain/engine/types.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { broadcastBookUpdate, broadcastEntityUpdate, broadcastTrade } from "../../realtime/broadcast.js";
import type { MarketServer, MarketSocket } from "../types.js";

// Payloads come from the network, so their declared types are not guaranteed.
// These check shape; the engine checks quantity and price ranges.
function isSubmitPayload(value: unknown): value is SubmitOrderPayload {
  if (typeof value !== "object" || value === null) return false;
  const { stockId, side, type, price, quantity } = value as Record<string, unknown>;
  return (
    typeof stockId === "string" &&
    (side === "buy" || side === "sell") &&
    (type === "market" || (type === "limit" && typeof price === "number")) &&
    typeof quantity === "number"
  );
}

function isCancelPayload(value: unknown): value is CancelOrderPayload {
  if (typeof value !== "object" || value === null) return false;
  const { stockId, orderId } = value as Record<string, unknown>;
  return typeof stockId === "string" && typeof orderId === "string";
}

export function registerOrderHandlers(
  io: MarketServer,
  socket: MarketSocket,
  deps: { orders: OrderService; entities: EntityService },
): void {
  /**
   * Rejects bad input and unbound connections, and turns thrown errors into a failed ack. Only an
   * OrderRejected message reaches the client; anything else is internal, so it is logged instead.
   */
  async function handle<T>(
    payload: unknown,
    isValid: (value: unknown) => value is T,
    ack: OrderAck,
    run: (payload: T, entityId: string, reply: OrderAck) => Promise<void>,
  ): Promise<void> {
    const reply: OrderAck = typeof ack === "function" ? ack : () => undefined;
    const entityId = socket.data.entityId as string | undefined;
    try {
      if (!entityId) throw new OrderRejected("This connection isn't bound to an entity.");
      if (!isValid(payload)) throw new OrderRejected("Malformed order request.");
      await run(payload, entityId, reply);
    } catch (error) {
      if (error instanceof OrderRejected) return reply({ ok: false, error: error.message });
      console.error("Order request failed:", error);
      reply({ ok: false, error: "Your order could not be placed. Try again." });
    }
  }

  socket.on("order:submit", (payload, ack) =>
    handle(payload, isSubmitPayload, ack, async ({ stockId, side, type, price, quantity }, entityId, reply) => {
      const order: Order = {
        id: randomUUID(),
        entityId,
        stockId,
        side,
        type,
        price: type === "limit" ? price : undefined,
        quantity,
        filledQuantity: 0,
        status: "open",
        createdAt: Date.now(),
      };
      const result = await deps.orders.submitOrder(order);
      reply({ ok: true, order: result.order });

      broadcastBookUpdate(io, deps.orders, stockId);
      const affected = new Set([entityId]);
      for (const { trade, buyerEntityId, sellerEntityId } of result.trades) {
        broadcastTrade(io, trade);
        affected.add(buyerEntityId).add(sellerEntityId);
      }
      affected.forEach((id) => broadcastEntityUpdate(io, deps, id));
    }),
  );

  socket.on("order:cancel", (payload, ack) =>
    handle(payload, isCancelPayload, ack, async ({ stockId, orderId }, entityId, reply) => {
      const cancelled = await deps.orders.cancelOrder(stockId, orderId, entityId);
      reply({ ok: true, order: cancelled });
      broadcastBookUpdate(io, deps.orders, stockId);
      broadcastEntityUpdate(io, deps, entityId);
    }),
  );
}

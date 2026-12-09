import { randomUUID } from "node:crypto";
import type {
  CancelOrderPayload,
  OrderAck,
  OrderResult,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import type { OrderService } from "../../services/orderService.js";
import type { Order } from "../../domain/engine/types.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { broadcastBookUpdate, broadcastEntityUpdate, broadcastTrade } from "../../realtime/broadcast.js";
import type { MarketServer, MarketSocket } from "../types.js";

const PLACE_FAILED = "Your order could not be placed. Try again.";
// Worded apart from placing, so a failed cancel never prompts a second order.
const CANCEL_FAILED = "Your order could not be cancelled. Try again.";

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
  deps: { orders: OrderService },
): void {
  const { entityId } = socket.data;
  if (!entityId) return;
  // Typed apart from `entityId`, whose narrowing does not reach the hoisted function below.
  const owner: string = entityId;

  /**
   * Rejects bad input and turns thrown errors into a failed ack. Only an OrderRejected message
   * reaches the client; anything else is internal, so it is logged and `fallback` is sent.
   */
  async function handle<T>(
    payload: unknown,
    isValid: (value: unknown) => value is T,
    ack: OrderAck,
    fallback: string,
    run: (payload: T, entityId: string, reply: (result: OrderResult) => void) => Promise<void>,
  ): Promise<void> {
    const reply = (result: OrderResult) => {
      if (typeof ack === "function") ack(result);
    };
    try {
      if (!isValid(payload)) throw new OrderRejected("Malformed order request.");
      await run(payload, owner, reply);
    } catch (error) {
      if (error instanceof OrderRejected) return reply({ ok: false, error: error.message });
      console.error("Order request failed:", error);
      reply({ ok: false, error: fallback });
    }
  }

  socket.on("order:submit", (payload, ack) =>
    handle(payload, isSubmitPayload, ack, PLACE_FAILED, async ({ stockId, side, type, price, quantity }, entityId, reply) => {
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
      affected.forEach((id) => broadcastEntityUpdate(io, deps.orders, id));
    }),
  );

  socket.on("order:cancel", (payload, ack) =>
    handle(payload, isCancelPayload, ack, CANCEL_FAILED, async ({ stockId, orderId }, entityId, reply) => {
      const cancelled = await deps.orders.cancelOrder(stockId, orderId, entityId);
      reply({ ok: true, order: cancelled });
      broadcastBookUpdate(io, deps.orders, stockId);
      broadcastEntityUpdate(io, deps.orders, entityId);
    }),
  );
}

import { randomUUID } from "node:crypto";
import {
  RATE_LIMITED_MESSAGE,
  type CancelOrderPayload,
  type OrderAck,
  type OrderResult,
  type SubmitOrderPayload,
} from "@trade-rush/shared";
import type { RateLimiter } from "../../domain/engine/rateLimiter.js";
import type { GroupService } from "../../services/groupService.js";
import type { OrderService } from "../../services/orderService.js";
import type { SuspensionService } from "../../services/suspensionService.js";
import type { Order } from "../../domain/engine/types.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { MarketSocket } from "../types.js";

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
  socket: MarketSocket,
  deps: {
    orders: OrderService;
    limiter: RateLimiter;
    groups: Pick<GroupService, "actingLedger">;
    suspensions?: Pick<SuspensionService, "assertActive">;
  },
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
      deps.suspensions?.assertActive(owner);
      // Resolved at each request: a merge or split may have moved this team since it connected.
      await run(payload, deps.groups.actingLedger(owner), reply);
    } catch (error) {
      if (error instanceof OrderRejected) return reply({ ok: false, error: error.message });
      console.error("Order request failed:", error);
      reply({ ok: false, error: fallback });
    }
  }

  // Counted before anything else, valid or not, so a script cannot probe faster than it may trade.
  socket.on("order:submit", (payload, ack) => {
    if (!deps.limiter.tryTake(owner, Date.now())) {
      if (typeof ack === "function") ack({ ok: false, error: RATE_LIMITED_MESSAGE, code: "rate_limited" });
      return;
    }
    return handle(payload, isSubmitPayload, ack, PLACE_FAILED, async ({ stockId, side, type, price, quantity }, entityId, reply) => {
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
      // Everyone else hears of it from the order's own event (ws/index.ts).
      const result = await deps.orders.submitOrder(order);
      reply({ ok: true, order: result.order });
    });
  });

  socket.on("order:cancel", (payload, ack) =>
    handle(payload, isCancelPayload, ack, CANCEL_FAILED, async ({ stockId, orderId }, entityId, reply) => {
      const cancelled = await deps.orders.cancelOrder(stockId, orderId, entityId);
      reply({ ok: true, order: cancelled });
    }),
  );
}

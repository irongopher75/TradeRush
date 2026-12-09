import type { AdminAck, AdminResult } from "@trade-rush/shared";
import { FeedRejected, isRecord } from "../../domain/market/news.js";
import { broadcastDividend, broadcastFeedItem } from "../../realtime/broadcast.js";
import type { FeedService } from "../../services/feedService.js";
import type { OrderService } from "../../services/orderService.js";
import type { MarketServer, MarketSocket } from "../types.js";

const POST_FAILED = "The post could not be sent. Try again.";
// Never "try again": the tool makes a new request id each run, so a blind rerun could pay twice.
const DIVIDEND_FAILED = "The dividend could not be confirmed. Check the feed before trying again.";

/** Handlers for an organizer's socket. Each checks the role itself, whoever registered it. */
export function registerAdminHandlers(io: MarketServer, socket: MarketSocket, deps: { orders: OrderService; feed: FeedService }): void {
  /**
   * Runs an organizer request and answers it. Only a FeedRejected message reaches the organizer;
   * anything else is internal, so it is logged and `fallback` is sent.
   */
  function handle(ack: AdminAck, fallback: string, run: () => AdminResult): void {
    if (socket.data.role !== "admin") return;
    let result: AdminResult;
    try {
      result = run();
    } catch (error) {
      if (error instanceof FeedRejected) result = { ok: false, error: error.message };
      else {
        console.error("Organizer request failed:", error);
        result = { ok: false, error: fallback };
      }
    }
    if (typeof ack === "function") ack(result);
  }

  for (const type of ["news", "rumour"] as const) {
    socket.on(`admin:${type}`, (payload, ack) =>
      handle(ack, POST_FAILED, () => {
        const { item, fresh } = deps.feed.post(type, payload);
        // Sent at once: the save follows in the background.
        if (fresh) broadcastFeedItem(io, item);
        return { ok: true, item };
      }),
    );
  }
  socket.on("admin:dividend", (payload, ack) =>
    handle(ack, DIVIDEND_FAILED, () => {
      const { item, credits, preview, fresh } = deps.feed.dividend(payload);
      if (isRecord(payload) && payload.preview === true) return { ok: true, preview };
      if (fresh) {
        broadcastFeedItem(io, item);
        broadcastDividend(io, deps.orders, item.id, item.stockId!, credits);
      }
      return { ok: true, item };
    }),
  );
}

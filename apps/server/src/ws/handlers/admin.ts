import type { AdminAck, AdminResult } from "@trade-rush/shared";
import type { MarketServer, MarketSocket } from "../types.js";

const NOT_AVAILABLE = "Not available yet.";

/** Handlers for an organizer's socket. Each checks the role itself, whoever registered it. */
export function registerAdminHandlers(_io: MarketServer, socket: MarketSocket, _deps: object): void {
  const refuse = (ack: AdminAck) => {
    const result: AdminResult = { ok: false, error: NOT_AVAILABLE };
    if (typeof ack === "function" && socket.data.role === "admin") ack(result);
  };

  socket.on("admin:news", (_payload, ack) => refuse(ack));
  socket.on("admin:rumour", (_payload, ack) => refuse(ack));
  socket.on("admin:dividend", (_payload, ack) => refuse(ack));
}

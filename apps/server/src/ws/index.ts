import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { ClientToServerEvents, ServerToClientEvents } from "@trade-rush/shared";
import type { OrderService } from "../services/orderService.js";
import type { EntityService } from "../services/entityService.js";
import { entityRoom, roleRoom, stockRoom } from "./rooms.js";
import { registerOrderHandlers } from "./handlers/orders.js";
import type { MarketServer } from "./types.js";

export interface SocketAuth {
  /**
   * No real auth yet — Phase 4 replaces this with a verified JWT. For now
   * the handshake's claimed entityId/role are trusted as-is.
   */
  entityId?: string;
  role: string;
}

export interface WsDeps {
  entities: EntityService;
  orders: OrderService;
  corsOrigin: string;
}

export function createSocketServer(httpServer: HttpServer, deps: WsDeps): MarketServer {
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: { origin: deps.corsOrigin },
  });

  io.use((socket, next) => {
    const auth = (socket.handshake.auth ?? {}) as Partial<SocketAuth>;
    if (!auth.role) {
      next(new Error("Missing role in socket auth"));
      return;
    }
    socket.data.role = auth.role;
    socket.data.entityId = auth.entityId;
    next();
  });

  io.on("connection", (socket) => {
    const { role, entityId } = socket.data as SocketAuth;
    socket.join(roleRoom(role));
    if (entityId) {
      socket.join(entityRoom(entityId));
      try {
        socket.emit("portfolio:update", deps.entities.get(entityId));
        socket.emit("orders:open", deps.orders.openOrders(entityId));
      } catch (error) {
        // Unknown entity. Phase 4's real auth will prevent this; until then,
        // log it so a bad/stale entityId doesn't go unnoticed during a live
        // event. The connection stays open — order:submit will reject it.
        console.warn(
          `Socket connected with unknown entityId "${entityId}":`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    // Rooms don't survive a disconnect: a reconnecting client re-subscribes,
    // and these snapshots cover whatever it missed.
    socket.on("stock:subscribe", (stockId) => {
      if (typeof stockId !== "string") return;
      socket.join(stockRoom(stockId));
      socket.emit("book:update", deps.orders.getBook(stockId));
      socket.emit("trades:recent", { stockId, trades: deps.orders.recentTrades(stockId) });
    });

    socket.on("stock:unsubscribe", (stockId) => {
      socket.leave(stockRoom(stockId));
    });

    registerOrderHandlers(io, socket, deps);
  });

  return io;
}

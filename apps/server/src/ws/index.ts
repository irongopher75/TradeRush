import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { OrderService } from "../services/orderService.js";
import type { EntityService } from "../services/entityService.js";
import { entityRoom, roleRoom, stockRoom } from "./rooms.js";
import { registerOrderHandlers } from "./handlers/orders.js";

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

export function createSocketServer(httpServer: HttpServer, deps: WsDeps): Server {
  const io = new Server(httpServer, {
    cors: { origin: deps.corsOrigin },
  });

  io.use((socket, next) => {
    const auth = socket.handshake.auth as SocketAuth;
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
      } catch {
        // Entity doesn't exist yet. Phase 4's real auth will prevent this case.
      }
    }

    socket.on("stock:subscribe", (stockId: string) => {
      socket.join(stockRoom(stockId));
      const book = deps.orders.getBook(stockId);
      socket.emit("book:update", { stockId, bids: book.bids, asks: book.asks });
    });

    socket.on("stock:unsubscribe", (stockId: string) => {
      socket.leave(stockRoom(stockId));
    });

    registerOrderHandlers(io, socket, deps);
  });

  return io;
}

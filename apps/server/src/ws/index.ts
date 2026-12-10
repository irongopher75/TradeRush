import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { TokenClaims } from "@trade-rush/shared";
import { SOCKET_PING_INTERVAL_MS, SOCKET_PING_TIMEOUT_MS } from "../config/constants.js";
import type { BankService } from "../services/bankService.js";
import type { FeedService } from "../services/feedService.js";
import type { OrderService } from "../services/orderService.js";
import { entityRoom, roleRoom, stockRoom } from "./rooms.js";
import { registerAdminHandlers } from "./handlers/admin.js";
import { registerLoanHandlers } from "./handlers/loans.js";
import { registerOrderHandlers } from "./handlers/orders.js";
import type { MarketServer } from "./types.js";

export interface WsDeps {
  orders: OrderService;
  feed: FeedService;
  bank: BankService;
  /** Throws unless this server signed the token and it has not expired. */
  verifyToken: (token: string) => TokenClaims;
  market: { readonly isOpen: boolean };
  corsOrigin: string;
}

export function createSocketServer(httpServer: HttpServer, deps: WsDeps): MarketServer {
  const io: MarketServer = new Server(httpServer, {
    cors: { origin: deps.corsOrigin },
    pingInterval: SOCKET_PING_INTERVAL_MS,
    pingTimeout: SOCKET_PING_TIMEOUT_MS,
  });

  // Identity comes only from the signed token; anything else the client claims is ignored.
  io.use((socket, next) => {
    try {
      socket.data = deps.verifyToken(socket.handshake.auth.token);
      // An organizer has no entity. Everyone else needs one this server holds.
      if (socket.data.role !== "admin") {
        if (!socket.data.entityId) throw new Error("no entity");
        deps.orders.portfolio(socket.data.entityId);
      }
      next();
    } catch {
      // Set only once the token has verified, so this server's own records are what is missing.
      if (socket.data.entityId) console.warn(`No entity ${socket.data.entityId} for a signed token.`);
      next(new Error("unauthorized"));
    }
  });

  // The hold on a stock in the participant's screen lifts when this arrives.
  deps.orders.onSaved((entityId) =>
    io.to(entityRoom(entityId)).emit("portfolio:update", deps.orders.portfolio(entityId)),
  );

  io.on("connection", (socket) => {
    const { role, entityId } = socket.data;
    if (role === "admin") {
      socket.join(roleRoom(role));
      socket.emit("market:status", { tradingOpen: deps.market.isOpen });
      socket.emit("feed:recent", deps.feed.recent());
      registerAdminHandlers(io, socket, deps);
      return;
    }
    if (!entityId) return;
    socket.join([roleRoom(role), entityRoom(entityId)]);
    socket.emit("market:status", { tradingOpen: deps.market.isOpen });
    socket.emit("portfolio:update", deps.orders.portfolio(entityId));
    socket.emit("orders:open", deps.orders.openOrders(entityId));
    socket.emit("feed:recent", deps.feed.recent());

    // Rooms don't survive a disconnect: a reconnecting client re-subscribes,
    // and these snapshots cover whatever it missed.
    socket.on("stock:subscribe", (stockId) => {
      if (typeof stockId !== "string") return;
      socket.join(stockRoom(stockId));
      socket.emit("book:update", deps.orders.snapshot(stockId));
      socket.emit("trades:recent", { stockId, trades: deps.orders.recentTrades(stockId) });
    });

    socket.on("stock:unsubscribe", (stockId) => {
      if (typeof stockId !== "string") return;
      socket.leave(stockRoom(stockId));
    });

    registerOrderHandlers(io, socket, deps);
    registerLoanHandlers(io, socket, deps);
  });

  return io;
}

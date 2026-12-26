import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import {
  MESSAGE_RATE_MAX,
  ORDER_RATE_MAX,
  ORDER_RATE_WINDOW_MS,
  RATE_LIMITED_MESSAGE,
  type TokenClaims,
} from "@trade-rush/shared";
import { SOCKET_PING_INTERVAL_MS, SOCKET_PING_TIMEOUT_MS } from "../config/constants.js";
import type { BankService } from "../services/bankService.js";
import type { BotService } from "../services/botService.js";
import type { RegistrationService } from "../services/registrationService.js";
import type { GroupService } from "../services/groupService.js";
import type { FeedService } from "../services/feedService.js";
import type { HaltService } from "../services/haltService.js";
import type { MarginCallService } from "../services/marginCallService.js";
import type { MarketService } from "../services/marketService.js";
import type { OrderService } from "../services/orderService.js";
import type { OrganizerStateService } from "../services/organizerStateService.js";
import type { RoundService } from "../services/roundService.js";
import type { SuspensionService } from "../services/suspensionService.js";
import {
  broadcastCancelled,
  broadcastExecuted,
  broadcastFeedItem,
  broadcastMarginCall,
  roundBroadcast,
  sendLedger,
} from "../realtime/broadcast.js";
import { RateLimiter } from "../domain/engine/rateLimiter.js";
import { entityRoom, roleRoom, stockRoom } from "./rooms.js";
import { registerAdminHandlers } from "./handlers/admin.js";
import { registerGroupHandlers } from "./handlers/entities.js";
import { registerLoanHandlers } from "./handlers/loans.js";
import { registerOrderHandlers } from "./handlers/orders.js";
import type { MarketServer } from "./types.js";

export interface WsDeps {
  orders: OrderService;
  feed: FeedService;
  bank: BankService;
  calls: MarginCallService;
  halts: HaltService;
  /** The market bots' switch (`admin:bots`); absent where a test does not use it, which then gets no answer. */
  bots?: BotService;
  /** The pause on registration (`admin:registration`); absent where a test does not use it. */
  registration?: RegistrationService;
  /** Market breaks and groups: which ledger each team trades on, and whether it may. */
  groups: GroupService;
  /** Teams the organizer has suspended: they cannot connect or trade. Absent where a test does not use it. */
  suspensions?: SuspensionService;
  /** Throws unless this server signed the token and it has not expired. */
  verifyToken: (token: string) => TokenClaims;
  /** `openRequest` answers `admin:open`; absent where a test does not use it, which then gets no answer. */
  market: Pick<MarketService, "isOpen"> & Partial<Pick<MarketService, "openRequest">>;
  /** The organizer console's state: sent on connect, and refreshed after every change. */
  organizer?: Pick<OrganizerStateService, "snapshot" | "markDirty">;
  /** The event clock: its state is sent to every socket on connect; absent where a test does not use it. */
  round?: RoundService;
  /** Restarts so far, sent to every participant on connect; absent where a test does not use it. */
  restarts?: { readonly epoch: number };
  corsOrigin: string;
  /** Per team, for LIMITED_REQUESTS; the default allows ORDER_RATE_MAX of them in ORDER_RATE_WINDOW_MS. */
  orderLimiter?: RateLimiter;
}

/** What changes the market's books or saves a write. Not a cancel: it can only follow an order. */
const LIMITED_REQUESTS: ReadonlySet<string> = new Set([
  "order:submit",
  "loan:borrow",
  "loan:repay",
  "group:invite",
  "group:respond",
  "group:split",
]);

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
        // Told apart from "unauthorized": the web app shows why, and does not try again.
        if (deps.suspensions?.isSuspended(socket.data.entityId)) return next(new Error("suspended"));
      }
      next();
    } catch {
      // Set only once the token has verified, so this server's own records are what is missing.
      if (socket.data.entityId) console.warn(`No entity ${socket.data.entityId} for a signed token.`);
      next(new Error("unauthorized"));
    }
  });

  const requests = deps.orderLimiter ?? new RateLimiter(ORDER_RATE_MAX, ORDER_RATE_WINDOW_MS);
  const messages = new RateLimiter(MESSAGE_RATE_MAX, ORDER_RATE_WINDOW_MS);
  const changed = () => deps.organizer?.markDirty();
  // Every order and cancel, whoever made it (a team, a margin call, a bot), reaches every screen from here.
  deps.orders.onExecuted((result) => {
    broadcastExecuted(io, deps.orders, result);
    changed();
  });
  deps.orders.onCancelled((order) => {
    broadcastCancelled(io, deps.orders, order);
    changed();
  });
  deps.calls.onNotice((entityId, notice) => {
    broadcastMarginCall(io, deps.orders, entityId, notice);
    changed();
  });
  // Every screen: each stock's badge, and the feed item that says why.
  deps.halts.onChange((updates, item) => {
    for (const update of updates) io.emit("halt:update", update);
    broadcastFeedItem(io, item);
    changed();
  });
  // A ratio moved by prices alone: the Bank card follows within a check.
  deps.calls.onRatioChange((entityId) => {
    io.to(entityRoom(entityId)).emit("portfolio:update", deps.orders.portfolio(entityId));
    changed();
  });

  // The hold on a stock in the participant's screen lifts when this arrives.
  deps.orders.onSaved((entityId) =>
    io.to(entityRoom(entityId)).emit("portfolio:update", deps.orders.portfolio(entityId)),
  );

  io.on("connection", (socket) => {
    const { role, entityId } = socket.data;
    // Everyone, organizers included: it carries nothing of the organizer's detail.
    if (deps.round) socket.emit("round:state", roundBroadcast(deps.round.state()));
    if (role === "admin") {
      socket.join(roleRoom(role));
      socket.emit("market:status", { tradingOpen: deps.market.isOpen });
      socket.emit("feed:recent", deps.feed.recent());
      socket.emit("halts:recent", deps.halts.snapshot());
      // At once, not throttled: a refreshed or second console starts complete.
      if (deps.organizer) socket.emit("admin:state", deps.organizer.snapshot());
      registerAdminHandlers(io, socket, deps);
      return;
    }
    if (!entityId) return;
    // Ahead of every handler, and counted valid or not, so a script cannot probe faster than it may act.
    socket.use(([event, ...args], next) => {
      const now = Date.now();
      if (messages.tryTake(entityId, now) && (!LIMITED_REQUESTS.has(event) || requests.tryTake(entityId, now))) return next();
      const ack: unknown = args.at(-1);
      if (typeof ack === "function") ack({ ok: false, error: RATE_LIMITED_MESSAGE, code: "rate_limited" });
    });
    // One live connection per team: a new login takes over, so two sessions never trade as one team.
    for (const other of io.sockets.sockets.values()) {
      if (other.id === socket.id || other.data.role === "admin" || other.data.entityId !== entityId) continue;
      other.emit("session:replaced");
      other.disconnect(true);
    }
    // A group's member is in its group ledger's room, never its own emptied one. Merges and splits
    // move connected sockets (broadcastGroups); one connecting later lands here.
    const ledger = deps.groups.ledgerOf(entityId);
    socket.join([roleRoom(role), entityRoom(ledger)]);
    socket.emit("market:status", { tradingOpen: deps.market.isOpen });
    // A screen that last saw another number has missed a restart and reads everything again.
    socket.emit("market:epoch", deps.restarts?.epoch ?? 0);
    sendLedger(socket, deps.orders, deps.calls, ledger);
    socket.emit("group:state", deps.groups.state(entityId));
    socket.emit("feed:recent", deps.feed.recent());
    socket.emit("halts:recent", deps.halts.snapshot());

    // Rooms don't survive a disconnect: a reconnecting client re-subscribes,
    // and these snapshots cover whatever it missed.
    socket.on("stock:subscribe", (stockId) => {
      if (typeof stockId !== "string" || !deps.orders.hasStock(stockId)) return;
      socket.join(stockRoom(stockId));
      socket.emit("book:update", deps.orders.snapshot(stockId));
      socket.emit("trades:recent", { stockId, trades: deps.orders.recentTrades(stockId) });
    });

    socket.on("stock:unsubscribe", (stockId) => {
      if (typeof stockId !== "string") return;
      socket.leave(stockRoom(stockId));
    });

    registerOrderHandlers(socket, { orders: deps.orders, groups: deps.groups, suspensions: deps.suspensions });
    registerLoanHandlers(io, socket, deps);
    registerGroupHandlers(io, socket, deps);
  });

  return io;
}

import { entityRoom, stockRoom } from "../ws/rooms.js";
import type { MarketServer, MarketSocket } from "../ws/types.js";
import type { GroupService } from "../services/groupService.js";
import type { MarginCallService } from "../services/marginCallService.js";
import type { OrderService, SubmitOrderResult } from "../services/orderService.js";
import type { Order, Trade } from "../domain/engine/types.js";
import type { FeedItem, MarginCallNotice, RoundBroadcast, RoundState } from "@trade-rush/shared";

export function broadcastBookUpdate(io: MarketServer, orders: OrderService, stockId: string): void {
  io.to(stockRoom(stockId)).emit("book:update", orders.snapshot(stockId));
}

/** An entity's cash, holdings, and open orders. */
export function broadcastEntityUpdate(
  io: MarketServer,
  orders: OrderService,
  entityId: string,
): void {
  io.to(entityRoom(entityId)).emit("portfolio:update", orders.portfolio(entityId));
  io.to(entityRoom(entityId)).emit("orders:open", orders.openOrders(entityId));
}

export function broadcastTrade(io: MarketServer, trade: Trade): void {
  io.to(stockRoom(trade.stockId)).emit("trade:executed", trade);
}

/** Any accepted order, whoever sent it: the book, each trade, and every entity it touched. */
export function broadcastExecuted(io: MarketServer, orders: OrderService, { order, trades }: SubmitOrderResult): void {
  broadcastBookUpdate(io, orders, order.stockId);
  const affected = new Set([order.entityId]);
  for (const { trade, buyerEntityId, sellerEntityId } of trades) {
    broadcastTrade(io, trade);
    affected.add(buyerEntityId).add(sellerEntityId);
  }
  affected.forEach((id) => broadcastEntityUpdate(io, orders, id));
}

export function broadcastCancelled(io: MarketServer, orders: OrderService, order: Order): void {
  broadcastBookUpdate(io, orders, order.stockId);
  broadcastEntityUpdate(io, orders, order.entityId);
}

/** To the called team only: what was done, then its portfolio after it. */
export function broadcastMarginCall(io: MarketServer, orders: OrderService, entityId: string, notice: MarginCallNotice): void {
  io.to(entityRoom(entityId)).emit("margin:call", notice);
  broadcastEntityUpdate(io, orders, entityId);
}

/** Each connected team the portfolio of the ledger it trades on, after a change that touches every team (the margin switch). */
export function broadcastPortfolios(io: MarketServer, orders: OrderService, groups: Pick<GroupService, "ledgerOf">): void {
  for (const socket of io.sockets.sockets.values()) {
    const { entityId, role } = socket.data;
    if (entityId && role !== "admin") socket.emit("portfolio:update", orders.portfolio(groups.ledgerOf(entityId)));
  }
}

/**
 * After a merge, split, invitation, answer or break. Every socket of each `moved` team, on every
 * device, leaves the room of the ledger it was on, joins the room of the ledger it trades on now,
 * and is sent that ledger's portfolio, open orders and margin notices; so nothing for an emptied
 * ledger reaches it again. Every team is sent its group state, as invitations and group sizes it
 * sees may have changed too.
 */
export function broadcastGroups(
  io: MarketServer,
  { orders, calls, groups }: { orders: OrderService; calls: MarginCallService; groups: GroupService },
  moved: string[] = [],
): void {
  const movedTeams = new Set(moved);
  for (const socket of io.sockets.sockets.values()) {
    const { entityId, role } = socket.data;
    if (!entityId || role === "admin") continue;
    if (movedTeams.has(entityId)) {
      const ledger = groups.ledgerOf(entityId);
      const room = entityRoom(ledger);
      for (const old of socket.rooms) if (old.startsWith(entityRoom("")) && old !== room) socket.leave(old);
      socket.join(room);
      sendLedger(socket, orders, calls, ledger);
    }
    socket.emit("group:state", groups.state(entityId));
  }
}

/** What a team's screen shows of the ledger it trades on: on connect, and after it moves. */
export function sendLedger(socket: MarketSocket, orders: OrderService, calls: MarginCallService, ledger: string): void {
  socket.emit("portfolio:update", orders.portfolio(ledger));
  socket.emit("orders:open", orders.openOrders(ledger));
  // A call made while this team was away is still told.
  socket.emit("margin:recent", calls.recent(ledger));
}

export function broadcastMarketStatus(io: MarketServer, tradingOpen: boolean): void {
  io.emit("market:status", { tradingOpen });
}

/** To every connected socket, participants and organizers alike. */
export function broadcastFeedItem(io: MarketServer, item: FeedItem): void {
  io.emit("feed:item", item);
}

/** Each credited holder: a one-time receipt, then their portfolio with the new cash. */
export function broadcastDividend(
  io: MarketServer,
  orders: OrderService,
  itemId: string,
  stockId: string,
  credits: { entityId: string; amount: number }[],
): void {
  for (const { entityId, amount } of credits) {
    io.to(entityRoom(entityId)).emit("dividend:received", { itemId, stockId, amount });
    io.to(entityRoom(entityId)).emit("portfolio:update", orders.portfolio(entityId));
  }
}

/** What every socket may know of the round: no interest prompt, no override switch. */
export function roundBroadcast({ phase, step, remainingMs, session, unlocked }: RoundState): RoundBroadcast {
  return { phase, label: step?.label ?? "", remainingMs, session, unlocked };
}

export function broadcastRound(io: MarketServer, state: RoundState): void {
  io.emit("round:state", roundBroadcast(state));
}

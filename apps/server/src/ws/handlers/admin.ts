import { HARD_STOP_WORD, INTEREST_RATE, money, type AdminAck, type AdminResult } from "@trade-rush/shared";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { FeedRejected, isRecord } from "../../domain/market/news.js";
import {
  broadcastDividend,
  broadcastEntityUpdate,
  broadcastFeedItem,
  broadcastGroups,
  broadcastPortfolios,
} from "../../realtime/broadcast.js";
import type { BankService } from "../../services/bankService.js";
import type { BotService } from "../../services/botService.js";
import type { RegistrationService } from "../../services/registrationService.js";
import type { FeedService } from "../../services/feedService.js";
import type { GroupService } from "../../services/groupService.js";
import type { HaltService } from "../../services/haltService.js";
import type { MarginCallService } from "../../services/marginCallService.js";
import type { MarketService } from "../../services/marketService.js";
import type { OrderService } from "../../services/orderService.js";
import type { OrganizerStateService } from "../../services/organizerStateService.js";
import type { RoundService } from "../../services/roundService.js";
import type { SuspensionService } from "../../services/suspensionService.js";
import { entityRoom } from "../rooms.js";
import type { MarketServer, MarketSocket } from "../types.js";
import { RequestMemory } from "../../services/requestMemory.js";

const POST_FAILED = "The post could not be sent. Try again.";
// Never "try again": the tool makes a new request id each run, so a blind rerun could pay twice.
const DIVIDEND_FAILED = "The dividend could not be confirmed. Check the feed before trying again.";
const CHANGE_FAILED = "The change could not be confirmed. Check the market before trying again.";
const INTEREST_FAILED = "The interest could not be confirmed. Check debts before trying again.";
const ROUND_FAILED = "The round change could not be confirmed. Check the console before trying again.";
const OPEN_FAILED = "The opening could not be confirmed. Check the market before trying again.";

/** Answered hard stops, one memory per server, so a retry on a new connection is recognised. */
const hardStops = new WeakMap<object, RequestMemory>();
function hardStopsOf(server: object): RequestMemory {
  const memory = hardStops.get(server) ?? new RequestMemory();
  hardStops.set(server, memory);
  return memory;
}

/** Handlers for an organizer's socket. Each checks the role itself, whoever registered it. */
export function registerAdminHandlers(
  io: MarketServer,
  socket: MarketSocket,
  deps: {
    orders: OrderService;
    feed: FeedService;
    bank: BankService;
    halts: HaltService;
    calls: MarginCallService;
    groups: GroupService;
    suspensions?: SuspensionService;
    bots?: BotService;
    registration?: RegistrationService;
    round?: RoundService;
    market: Partial<Pick<MarketService, "openRequest">>;
    organizer?: Pick<OrganizerStateService, "markDirty">;
  },
): void {
  /**
   * Runs an organizer request and answers it. Only a FeedRejected or OrderRejected message reaches
   * the organizer; anything else is internal, so it is logged and `fallback` is sent. After an
   * answered request the console's state is refreshed (at most once a second, so a preview costs nothing).
   */
  async function handle(ack: AdminAck, fallback: string, run: () => AdminResult | Promise<AdminResult>): Promise<void> {
    if (socket.data.role !== "admin") return;
    let result: AdminResult;
    try {
      result = await run();
      deps.organizer?.markDirty();
    } catch (error) {
      if (error instanceof FeedRejected || error instanceof OrderRejected) result = { ok: false, error: error.message };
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
  socket.on("admin:margin", (payload, ack) =>
    handle(ack, CHANGE_FAILED, () => {
      const { done, fresh } = deps.bank.setMargin(payload);
      // Every Bank card shows the switch at once.
      if (fresh) broadcastPortfolios(io, deps.orders, deps.groups);
      return { ok: true, done };
    }),
  );
  // Each halt and resume reaches every screen through HaltService.onChange (ws/index.ts).
  socket.on("admin:halt", (payload, ack) => handle(ack, CHANGE_FAILED, () => ({ ok: true, done: deps.halts.halt(payload).done })));
  // Turned off, every bot resting order is cancelled, and each cancel reaches every screen (ws/index.ts).
  const { bots } = deps;
  if (bots) socket.on("admin:bots", (payload, ack) => handle(ack, CHANGE_FAILED, () => ({ ok: true, done: bots.setOn(payload).done })));
  const { registration } = deps;
  if (registration) {
    socket.on("admin:registration", (payload, ack) =>
      handle(ack, CHANGE_FAILED, () => ({ ok: true, done: registration.setOpen(payload).done })),
    );
  }
  // The break reaches every screen as its feed item, and every team its group state; the organizer who sent it is answered too.
  socket.on("admin:break", (payload, ack) =>
    handle(ack, CHANGE_FAILED, () => {
      const { done, fresh, item } = deps.groups.setBreak(payload);
      if (fresh && item) broadcastFeedItem(io, item);
      if (fresh) broadcastGroups(io, deps);
      return { ok: true, done };
    }),
  );
  // For a captain who is missing or unwilling: every member moves back to its own ledger, as on a captain's split.
  socket.on("admin:split", (payload, ack) =>
    handle(ack, CHANGE_FAILED, async () => {
      const { done, fresh, item, affected } = await deps.groups.splitByName(payload);
      if (fresh) broadcastGroups(io, deps, affected);
      if (fresh && item) broadcastFeedItem(io, item);
      return { ok: true, done };
    }),
  );
  // The team is told and disconnected at once; its cancelled orders reach every screen from OrderService (ws/index.ts).
  const { suspensions } = deps;
  if (suspensions) {
    socket.on("admin:suspend", (payload, ack) =>
      handle(ack, CHANGE_FAILED, () => {
        const { done, fresh, entityId } = suspensions.suspend(payload);
        if (fresh) {
          io.to(entityRoom(entityId)).emit("account:suspended");
          io.in(entityRoom(entityId)).disconnectSockets(true);
        }
        return { ok: true, done };
      }),
    );
    socket.on("admin:reinstate", (payload, ack) =>
      handle(ack, CHANGE_FAILED, () => ({ ok: true, done: suspensions.reinstate(payload).done })),
    );
  }
  // The announcement and bot start follow from MarketService, once, whether this or the terminal opened it.
  const { market } = deps;
  if (market.openRequest) {
    socket.on("admin:open", (payload, ack) =>
      handle(ack, OPEN_FAILED, async () => ({ ok: true, ...(await market.openRequest!(payload)) })),
    );
  }
  // The clock's own changes reach every screen through RoundService.onChange (index.ts). Words are checked by the service.
  const { round } = deps;
  if (round) {
    socket.on("round:start", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.start(payload).done })));
    socket.on("round:pause", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.pause(payload).done })));
    socket.on("round:resume", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.resume(payload).done })));
    socket.on("round:skip", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.skip(payload).done })));
    socket.on("round:extend", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.extend(payload).done })));
    socket.on("round:override", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.override(payload).done })));
    socket.on("round:endSession", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.endSession(payload).done })));
    socket.on("round:close", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.close(payload).done })));
    socket.on("round:back", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.back(payload).done })));
    socket.on("round:restart", (payload, ack) => handle(ack, ROUND_FAILED, () => ({ ok: true, done: round.restart(payload).done })));
  }
  // The kill switch: every company halted until resumed and the clock paused, answered once. The
  // halt and the pause share the request id, so a repeat of the whole request changes nothing.
  socket.on("admin:hardStop", (payload, ack) =>
    handle(ack, CHANGE_FAILED, () => {
      if (!isRecord(payload) || payload.word !== HARD_STOP_WORD) throw new FeedRejected(`Type ${HARD_STOP_WORD} to confirm.`);
      // Remembered as a whole: a late retry must not pause a clock that was started or resumed since.
      const { done } = hardStopsOf(io).once("hardStop", payload, (requestId) => {
        const halted = deps.halts.halt({ requestId, action: "halt" });
        // A clock that is already paused or not started refuses.
        let paused = false;
        try {
          round?.pause({ requestId });
          paused = round !== undefined;
        } catch (error) {
          if (!(error instanceof FeedRejected)) throw error;
        }
        return { done: `${halted.done}${paused ? " The round clock is paused." : ""} Resume trading and the round separately.` };
      });
      return { ok: true, done };
    }),
  );
  socket.on("admin:interest", (payload, ack) =>
    handle(ack, INTEREST_FAILED, () => {
      const { charges, preview, fresh } = deps.bank.interest(payload);
      if (isRecord(payload) && payload.preview === true) return { ok: true, interest: preview };
      if (fresh) charges.forEach(({ entityId }) => broadcastEntityUpdate(io, deps.orders, entityId));
      const teams = `${preview.debtors} team${preview.debtors === 1 ? "" : "s"} in debt`;
      return { ok: true, done: `Charged ₹${money(preview.total)} interest (${Math.round(INTEREST_RATE * 100)}%) to ${teams}.` };
    }),
  );
}

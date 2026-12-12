import type { GroupAck, GroupResult } from "@trade-rush/shared";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { isRecord } from "../../domain/market/news.js";
import { broadcastFeedItem, broadcastGroups } from "../../realtime/broadcast.js";
import type { GroupOutcome, GroupService } from "../../services/groupService.js";
import type { MarginCallService } from "../../services/marginCallService.js";
import type { OrderService } from "../../services/orderService.js";
import type { OrganizerStateService } from "../../services/organizerStateService.js";
import type { MarketServer, MarketSocket } from "../types.js";

// Never "try again": a merge or split may have happened whose answer was lost.
const GROUP_FAILED = "Your request could not be completed. Check your Group card before trying again.";

/** A split says whether it is fresh; an invitation or answer always is. */
type Outcome = GroupOutcome & { fresh?: boolean };

/** A participant's invitations, answers and split. Registered for participants only. */
export function registerGroupHandlers(
  io: MarketServer,
  socket: MarketSocket,
  deps: {
    orders: OrderService;
    calls: MarginCallService;
    groups: GroupService;
    organizer?: Pick<OrganizerStateService, "markDirty">;
  },
): void {
  const { entityId } = socket.data;
  if (!entityId || socket.data.role === "admin") return;
  const owner: string = entityId;

  /**
   * Runs the request and answers it, then moves and tells every team it affected. Only an
   * OrderRejected message reaches the client; anything else is internal, so it is logged and
   * GROUP_FAILED is sent. A repeated split (not fresh) is answered and changes nothing.
   */
  async function handle(ack: GroupAck, run: () => Outcome | Promise<Outcome>): Promise<void> {
    const reply = (result: GroupResult) => {
      if (typeof ack === "function") ack(result);
    };
    try {
      const { done, affected, item, fresh = true } = await run();
      reply({ ok: true, done });
      if (!fresh) return;
      broadcastGroups(io, deps, affected);
      if (item) broadcastFeedItem(io, item);
      deps.organizer?.markDirty();
    } catch (error) {
      if (error instanceof OrderRejected) return reply({ ok: false, error: error.message });
      console.error("Group request failed:", error);
      reply({ ok: false, error: GROUP_FAILED });
    }
  }

  const field = (payload: unknown, key: string) => (isRecord(payload) ? payload[key] : undefined);
  socket.on("group:invite", (payload, ack) => handle(ack, () => deps.groups.invite(owner, field(payload, "teamName"))));
  socket.on("group:respond", (payload, ack) =>
    handle(ack, () => deps.groups.respond(owner, field(payload, "inviteId"), field(payload, "accept"))),
  );
  socket.on("group:split", (payload, ack) => handle(ack, () => deps.groups.split(owner, field(payload, "requestId"))));
}

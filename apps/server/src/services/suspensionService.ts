import { randomUUID } from "node:crypto";
import { SUSPEND_WORD, SUSPENDED_MESSAGE } from "@trade-rush/shared";
import type { Write } from "../db/repositories/saveWrite.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import { FeedRejected, isRecord } from "../domain/market/news.js";
import type { Participant } from "../domain/regulator/standings.js";
import { AuthError, parseName } from "./authService.js";
import type { OrderService } from "./orderService.js";
import type { RequestMemory } from "./requestMemory.js";
import type { WriteQueue } from "./writeQueue.js";

/** What a suspension or reinstatement did. `entityId`: the team's own ledger id. */
export interface SuspensionOutcome {
  done: string;
  entityId: string;
}

/**
 * Teams the organizer has taken out of the event. A suspended team cannot log in, connect or send an
 * order, cancel, loan or repayment; its holdings, cash and history stay as they were, and reinstating it
 * undoes everything. Suspending cancels the team's open orders first. Each change is one "suspend" or
 * "reinstate" EventLog row, saved later than memory is changed; at boot `replay` rebuilds the set from
 * those rows, oldest first. A team in a group is refused (split the group first), and so is a bot.
 */
export class SuspensionService {
  private suspended = new Set<string>();

  constructor(
    private deps: {
      writes: WriteQueue<Write>;
      requests: RequestMemory;
      orders: Pick<OrderService, "openOrders" | "cancel">;
      /** Every participant team known. */
      teams: () => Participant[];
      /** A team's group ledger id, else its own. */
      ledgerOf: (ownId: string) => string;
      now?: () => number;
    },
  ) {}

  isSuspended(entityId: string): boolean {
    return this.suspended.has(entityId);
  }

  /** Throws OrderRejected for a suspended team. */
  assertActive(entityId: string): void {
    if (this.suspended.has(entityId)) throw new OrderRejected(SUSPENDED_MESSAGE);
  }

  /** At boot: the saved rows, oldest first. A later row for the same team wins. */
  replay(rows: { type: string; payload: unknown }[]): void {
    for (const { type, payload } of rows) {
      const entityId = isRecord(payload) ? payload.entityId : undefined;
      if (typeof entityId !== "string") continue;
      if (type === "suspend") this.suspended.add(entityId);
      else if (type === "reinstate") this.suspended.delete(entityId);
    }
  }

  /** `{ requestId, teamName, word }`. Throws FeedRejected. A repeated request id returns the first answer and changes nothing. */
  suspend(payload: unknown): SuspensionOutcome & { fresh: boolean } {
    return this.deps.requests.once("suspend", payload, (requestId) => {
      if (!isRecord(payload) || payload.word !== SUSPEND_WORD) {
        throw new FeedRejected(`Type ${SUSPEND_WORD} to suspend a team.`);
      }
      const team = this.find(payload.teamName);
      if (this.suspended.has(team.id)) throw new FeedRejected(`${team.name} is already suspended.`);
      if (this.deps.ledgerOf(team.id) !== team.id) {
        throw new FeedRejected(`${team.name} is in a group. Split the group first, then suspend.`);
      }
      // First, so their cancels are saved before the suspension is.
      for (const order of this.deps.orders.openOrders(team.id)) this.deps.orders.cancel(order.stockId, order.id, team.id);
      this.suspended.add(team.id);
      this.save("suspend", team.id, requestId);
      return { done: `${team.name} is suspended.`, entityId: team.id };
    });
  }

  /** `{ requestId, teamName }`. Throws FeedRejected. A repeated request id returns the first answer and changes nothing. */
  reinstate(payload: unknown): SuspensionOutcome & { fresh: boolean } {
    return this.deps.requests.once("reinstate", payload, (requestId) => {
      const team = this.find(isRecord(payload) ? payload.teamName : undefined);
      if (!this.suspended.has(team.id)) throw new FeedRejected(`${team.name} is not suspended.`);
      this.suspended.delete(team.id);
      this.save("reinstate", team.id, requestId);
      return { done: `${team.name} is reinstated.`, entityId: team.id };
    });
  }

  private find(teamName: unknown): Participant {
    let code: string | undefined;
    try {
      code = parseName(teamName).teamCode;
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
    }
    const team = code === undefined ? undefined : this.deps.teams().find(({ name }) => parseName(name).teamCode === code);
    if (!team) throw new FeedRejected(`There is no team called “${typeof teamName === "string" ? teamName.trim() : ""}”.`);
    return team;
  }

  private save(type: "suspend" | "reinstate", entityId: string, requestId: string): void {
    const item = { id: randomUUID(), type, postedAt: (this.deps.now ?? Date.now)(), details: { entityId } };
    this.deps.writes.push({ feed: { item, credits: [], answer: { requestId } } });
  }
}

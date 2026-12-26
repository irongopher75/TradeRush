import { randomUUID } from "node:crypto";
import type { GroupPayload } from "../db/repositories/groupRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import type { Trade } from "../domain/engine/types.js";
import type { Entity } from "../domain/entities/entity.js";
import { FeedRejected } from "../domain/market/news.js";
import type { EntityService } from "./entityService.js";
import type { GroupService } from "./groupService.js";
import type { OrderService } from "./orderService.js";
import type { WriteQueue } from "./writeQueue.js";

/** Every ledger, group and price as they stood at a moment. */
interface Checkpoint {
  at: number;
  ledgers: Entity[];
  groups: GroupPayload[];
  /** Each stock's recent trades, so prices are back the moment a restart is made. */
  trades: Record<string, Trade[]>;
}

const zeroed = (by: Record<string, number>): Record<string, number> => Object.fromEntries(Object.keys(by).map((key) => [key, 0]));

/**
 * The points an organizer can restart from: session 0 is the state the market opened with, session
 * n the state session n first began with. A restart puts every ledger and group back, cancels open
 * orders and hides the trades made since, which stay in the database.
 */
export class RestartService {
  private checkpoints = new Map<number, Checkpoint>();
  private restarts = 0;
  /** Restarts whose save has finished, so a screen reading again sees it. */
  private saved = 0;
  private finishing: Promise<void> = Promise.resolve();

  constructor(
    private deps: {
      entities: EntityService;
      orders: Pick<OrderService, "cancelAll" | "flush" | "recentTrades" | "restoreTrades">;
      groups: Pick<GroupService, "snapshot" | "restore" | "nameOf" | "stamp">;
      writes: WriteQueue<Write>;
      stockIds: string[];
      isSuspended(ownId: string): boolean;
      /** Drops what was only true of the undone time: halts, margin calls, the bots' signals. */
      forget(): void;
      /** Tells every screen, once the restored state can be read back. */
      changed(epoch: number): void;
    },
  ) {}

  /** How many restarts there have been: a screen that sees it change reads everything again. */
  get epoch(): number {
    return this.saved;
  }

  /** At boot: the saved starting points and restarts, oldest first. */
  load(rows: { type: string; payload: unknown; createdAt: Date }[]): void {
    for (const { type, payload, createdAt } of rows) {
      const { session, forgotten, ledgers, groups, trades } = payload as { session: number; forgotten?: boolean } & Checkpoint;
      if (type === "restart") this.restarts += 1;
      if (type === "restart" || forgotten) this.dropAfter(session);
      else this.checkpoints.set(session, { at: createdAt.getTime(), ledgers, groups, trades });
    }
    this.saved = this.restarts;
  }

  /** Keeps the state now as this session's starting point, unless it already has one. */
  capture(session: number): void {
    if (this.checkpoints.has(session)) return;
    const trades = Object.fromEntries(this.deps.stockIds.map((stockId) => [stockId, this.deps.orders.recentTrades(stockId)]));
    const checkpoint = structuredClone({ at: this.deps.groups.stamp(), ledgers: this.deps.entities.all(), groups: this.deps.groups.snapshot(), trades });
    this.checkpoints.set(session, checkpoint);
    const { at, ...kept } = checkpoint;
    this.record(at, { session, ...kept });
  }

  /**
   * Trading has gone back into an earlier session, so later sessions will begin again: their starting
   * points are taken afresh then, and do not wipe what is traded from here.
   */
  forgetAfter(session: number): void {
    if (![...this.checkpoints.keys()].some((later) => later > session)) return;
    this.dropAfter(session);
    this.record(this.deps.groups.stamp(), { session, forgotten: true });
  }

  /**
   * Puts the session's starting point back, in memory at once and in the database through the write
   * queue. The caller must already refuse new orders, or refuse them before anything else runs.
   * Throws FeedRejected, changing nothing.
   */
  restore(session: number): void {
    const saved = this.checkpoints.get(session);
    if (!saved) {
      throw new FeedRejected(session === 0 ? "There is no opening position to go back to." : `Session ${session} has not started yet.`);
    }
    const regrouped = saved.groups.flatMap((group) => group.members).find(({ entityId }) => this.deps.isSuspended(entityId));
    if (regrouped) throw new FeedRejected(`Reinstate ${this.deps.groups.nameOf(regrouped.entityId)} first: it was in a group then.`);

    this.deps.orders.cancelAll();
    for (const stockId of this.deps.stockIds) this.deps.orders.restoreTrades(stockId, [...(saved.trades[stockId] ?? [])]);
    const before = new Map(saved.ledgers.map((ledger) => [ledger.id, ledger]));
    const formed = new Set(this.deps.groups.snapshot().map(({ groupId }) => groupId));
    // A group formed since is emptied; anything else that did not exist then keeps what it has.
    const ledgers = this.deps.entities.all().flatMap((current) => {
      const then = before.get(current.id);
      if (!then && !formed.has(current.id)) return [];
      // A stock first bought since is written back as nothing, not left as it is in the database.
      const holdings = { ...zeroed(current.holdings), ...then?.holdings };
      const averageCost = { ...zeroed(current.averageCost), ...then?.averageCost };
      return [then ? { ...then, holdings, averageCost } : { ...current, cash: 0, debt: 0, holdings, averageCost }];
    });
    this.deps.entities.commit(ledgers);
    this.deps.groups.restore(saved.groups);
    const postedAt = this.deps.groups.stamp();
    const payload = { session, from: new Date(saved.at).toISOString(), stocks: this.deps.stockIds, groups: saved.groups };
    this.deps.writes.push({ restart: { id: randomUUID(), postedAt, ledgers, payload } });
    const epoch = (this.restarts += 1);
    this.dropAfter(session);
    this.deps.forget();
    // Screens read the history back from the database, so they are told only once it is saved.
    this.finishing = this.finishing
      .then(() => this.deps.orders.flush())
      .then(() => this.deps.changed((this.saved = epoch)))
      .catch((error: unknown) => console.error("Telling the screens about a restart failed:", error));
  }

  /** Resolves once every screen has been told about the latest restart. */
  settled(): Promise<void> {
    return this.finishing;
  }

  private record(postedAt: number, details: object): void {
    const item = { id: randomUUID(), type: "checkpoint" as const, postedAt, details: { stocks: this.deps.stockIds, ...details } };
    this.deps.writes.push({ feed: { item, credits: [] } });
  }

  /** Later sessions' starting points belong to the time now undone. */
  private dropAfter(session: number): void {
    for (const later of [...this.checkpoints.keys()]) if (later > session) this.checkpoints.delete(later);
  }
}

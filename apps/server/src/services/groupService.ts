import { randomUUID } from "node:crypto";
import { BREAK_MESSAGE, type FeedItem } from "@trade-rush/shared";
import type { Write } from "../db/repositories/saveWrite.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import { FeedRejected } from "../domain/market/news.js";
import type { FeedService } from "./feedService.js";
import type { RequestMemory } from "./requestMemory.js";
import type { WriteQueue } from "./writeQueue.js";

/**
 * Market breaks (and, from Phase 7's merge tasks, the groups that form during one). A break refuses
 * every new order (`assertTradable`, wired into `OrderRules`), whoever sends it: a team, a bot or a
 * margin call. Cancels, loans, repayments, interest and dividends do not go through that rule and
 * keep working. A break is not a halt: it never touches the halts, so a manual halt outlasts it.
 * The switch is saved as one "break" ledger event (latest wins at boot).
 */
export class GroupService {
  private breakOn = false;

  constructor(
    private deps: {
      feed: FeedService;
      writes: WriteQueue<Write>;
      requests: RequestMemory;
      isTradingOpen: () => boolean;
      now?: () => number;
    },
  ) {}

  get onBreak(): boolean {
    return this.breakOn;
  }

  /** Throws OrderRejected while the market is on a break. */
  assertTradable(): void {
    if (this.breakOn) throw new OrderRejected(BREAK_MESSAGE);
  }

  /**
   * The organizer's `{ requestId, on }`. Starting needs an open market and no break running; ending
   * needs a break. Throws FeedRejected. A repeated request id returns the first answer, not fresh,
   * and does nothing. A fresh answer carries the feed item to send to every screen.
   */
  setBreak(payload: unknown): { done: string; fresh: boolean; item?: FeedItem } {
    return this.deps.requests.once("break", payload, (requestId) => {
      const { on } = payload as Record<string, unknown>;
      if (typeof on !== "boolean") throw new FeedRejected("Say whether the market break starts or ends.");
      if (on && !this.deps.isTradingOpen()) throw new FeedRejected("A break needs an open market.");
      if (on === this.breakOn) throw new FeedRejected(on ? "The market is already on a break." : "The market is not on a break.");
      this.breakOn = on;
      const postedAt = (this.deps.now ?? Date.now)();
      this.deps.writes.push({ feed: { item: { id: randomUUID(), type: "break", postedAt, details: { on } }, credits: [], answer: { requestId } } });
      const item = this.deps.feed.announce(
        on ? "The market is on a break. New orders are refused until it ends; teams may merge." : "The break is over. Trading resumes.",
      );
      return { done: on ? "The market is on a break." : "The break has ended.", item };
    });
  }

  /** At boot: the payload of the latest break row; none means no break. */
  restoreBreak(latest: Record<string, unknown> | null): void {
    this.breakOn = latest?.on === true;
  }
}

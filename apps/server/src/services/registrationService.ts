import { randomUUID } from "node:crypto";
import { REGISTRATION_PAUSED_MESSAGE } from "@trade-rush/shared";
import type { Write } from "../db/repositories/saveWrite.js";
import { FeedRejected } from "../domain/market/news.js";
import type { RequestMemory } from "./requestMemory.js";
import type { WriteQueue } from "./writeQueue.js";

const MARKET_OPEN = "The market is open. Registration is closed for good.";

/**
 * The organizer's pause on registration, for the time before the market opens. Paused, no new team
 * can register; resumed, registration is as it was. Opening the market closes registration for good
 * (the bots are sized from the final headcount), whatever this switch says, so it cannot be changed
 * once the market is open. Each change is one `registration_switch` write, the latest of which is
 * restored at boot; with none saved, registration is not paused.
 */
export class RegistrationService {
  private paused = false;

  constructor(
    private deps: {
      writes: WriteQueue<Write>;
      requests: RequestMemory;
      isMarketOpen: () => boolean;
      now?: () => number;
    },
  ) {}

  /** True while the organizer has paused registration. Says nothing of the market being open. */
  get isPaused(): boolean {
    return this.paused;
  }

  /** Registration can take a new team: the market is not open and it is not paused. */
  get isOpen(): boolean {
    return !this.paused && !this.deps.isMarketOpen();
  }

  /** What a team that cannot register is told. Only meaningful while paused. */
  get pausedMessage(): string {
    return REGISTRATION_PAUSED_MESSAGE;
  }

  /** The organizer's `{ requestId, open }`. Throws FeedRejected. A repeated request id returns the first answer and changes nothing. */
  setOpen(payload: unknown): { done: string } {
    return this.deps.requests.once("registration", payload, (requestId) => {
      const { open } = payload as Record<string, unknown>;
      if (typeof open !== "boolean") throw new FeedRejected("Say whether registration is open or paused.");
      if (this.deps.isMarketOpen()) throw new FeedRejected(MARKET_OPEN);
      this.paused = !open;
      const item = { id: randomUUID(), type: "registration_switch" as const, postedAt: (this.deps.now ?? Date.now)(), details: { open } };
      this.deps.writes.push({ feed: { item, credits: [], answer: { requestId } } });
      return { done: open ? "Registration is open again." : "Registration is paused." };
    });
  }

  /** At boot: the payload of the latest saved switch; with none saved, not paused. */
  restore(latest: Record<string, unknown> | null): void {
    this.paused = latest?.open === false;
  }
}

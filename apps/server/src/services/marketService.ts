import { MARKET_POLL_MS, MARKET_READ_TIMEOUT_MS } from "../config/constants.js";
import * as stockRepo from "../db/repositories/stockRepo.js";
import { parseRequestId } from "../domain/market/news.js";
import { COMPANIES } from "../domain/market/stocks.js";
import { RequestMemory } from "./requestMemory.js";

const OPENED = "Market open. Registration closed.";
const ALREADY_OPEN = "The market is already open.";

/** Lists the six companies once. Writes nothing and returns false if any is already there. */
export async function seedCompanies(
  repo: Pick<typeof stockRepo, "anyExists" | "insert"> = stockRepo,
): Promise<boolean> {
  if (await repo.anyExists(COMPANIES.map((company) => company.symbol))) return false;
  await repo.insert(COMPANIES);
  return true;
}

/** Rejects if `promise` has not settled within `ms`, so a hung read cannot stop the polling. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ms}ms`)), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

/**
 * Caches the one-way market opening switch so the order path never waits on the
 * database. The organizer opens it from the console (`open`) or with the terminal
 * command, which writes the switch from another process, so the server also polls
 * for it until it has seen the market open. Either way the opening is announced once.
 */
export class MarketService {
  private opened = false;
  private announced = false;
  private onOpen: () => void = () => undefined;
  private opening: Promise<void> | undefined;

  constructor(
    private read: () => Promise<boolean>,
    private write: () => Promise<void>,
    private requests = new RequestMemory(),
  ) {}

  get isOpen(): boolean {
    return this.opened;
  }

  async refresh(): Promise<boolean> {
    // Only ever sets it: a slow read answering late must not close the market again.
    if (!this.opened && (await this.read())) this.opened = true;
    return this.opened;
  }

  /**
   * Saves the switch, then opens at once and announces it, unless this server has already seen
   * the market open. `fresh` is true only for the call that opened it.
   */
  async open(): Promise<{ fresh: boolean }> {
    if (this.opened) return { fresh: false };
    if (this.opening) {
      await this.opening;
      return { fresh: false };
    }
    this.opening = this.write();
    try {
      await this.opening;
    } finally {
      this.opening = undefined;
    }
    this.opened = true;
    this.announce();
    return { fresh: true };
  }

  /** The organizer's `{ requestId }`: a retry is answered as it was first, and changes nothing. */
  async openRequest(payload: unknown): Promise<{ done: string }> {
    parseRequestId(payload);
    const { fresh } = await this.open();
    const { done } = this.requests.once("open", payload, () => ({ done: fresh ? OPENED : ALREADY_OPEN }));
    return { done };
  }

  /**
   * Calls `onOpen` once, when the market opens (a poll finds it, or `open`). A market that is
   * already open is not announced. Returns a function that stops polling.
   */
  watch(onOpen: () => void, intervalMs = MARKET_POLL_MS): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    this.onOpen = onOpen;
    if (this.opened) this.announced = true;

    // Each poll is scheduled after the last one finishes, so slow reads never overlap.
    const poll = async (): Promise<void> => {
      try {
        await withTimeout(this.refresh(), MARKET_READ_TIMEOUT_MS);
      } catch (error) {
        console.error("Failed to read the market state:", error);
      }
      if (stopped) return;
      if (!this.opened) {
        timer = setTimeout(poll, intervalMs);
        return;
      }
      this.announce();
    };

    if (!this.opened) timer = setTimeout(poll, intervalMs);

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  private announce(): void {
    if (this.announced) return;
    this.announced = true;
    try {
      this.onOpen();
    } catch (error) {
      console.error("Failed to announce the market opening:", error);
    }
  }
}

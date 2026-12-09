import { MARKET_POLL_MS, MARKET_READ_TIMEOUT_MS } from "../config/constants.js";
import * as stockRepo from "../db/repositories/stockRepo.js";
import { COMPANIES } from "../domain/market/stocks.js";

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
 * database. The organizer's command writes the switch from another process, so
 * the server polls for it until it has seen the market open.
 */
export class MarketService {
  private open = false;

  constructor(private read: () => Promise<boolean>) {}

  get isOpen(): boolean {
    return this.open;
  }

  async refresh(): Promise<boolean> {
    // Only ever sets it: a slow read answering late must not close the market again.
    if (!this.open && (await this.read())) this.open = true;
    return this.open;
  }

  /**
   * Calls `onOpen` once, when a poll finds the market has opened. A market that
   * is already open is not announced. Returns a function that stops polling.
   */
  watch(onOpen: () => void, intervalMs = MARKET_POLL_MS): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;

    // Each poll is scheduled after the last one finishes, so slow reads never overlap.
    const poll = async (): Promise<void> => {
      try {
        await withTimeout(this.refresh(), MARKET_READ_TIMEOUT_MS);
      } catch (error) {
        console.error("Failed to read the market state:", error);
      }
      if (stopped) return;
      if (!this.open) {
        timer = setTimeout(poll, intervalMs);
        return;
      }
      try {
        onOpen();
      } catch (error) {
        console.error("Failed to announce the market opening:", error);
      }
    };

    if (!this.open) timer = setTimeout(poll, intervalMs);

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
}

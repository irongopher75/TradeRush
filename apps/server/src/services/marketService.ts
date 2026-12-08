import { MARKET_POLL_MS } from "../config/constants.js";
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
    if (!this.open) this.open = await this.read();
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
        await this.refresh();
      } catch (error) {
        console.error("Failed to read the market state:", error);
      }
      if (stopped) return;
      if (this.open) onOpen();
      else timer = setTimeout(poll, intervalMs);
    };

    if (!this.open) timer = setTimeout(poll, intervalMs);

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
}

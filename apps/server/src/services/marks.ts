import { FINAL_MARK_WINDOW_MS, MARK_WINDOW_MS, markOf, type Trade } from "@trade-rush/shared";
import type { PriceOf } from "../domain/bank/margin.js";

/**
 * Each company's mark (`markOf`), read many times for every trade and worked out once: again only
 * when the company's list of trades is replaced, or the closing bell changes how far back it looks.
 */
export function createMarks(deps: {
  openingPrice: PriceOf;
  /** Oldest first; a new list on every change, never the same one changed. */
  recentTrades: (stockId: string) => Trade[];
  isClosed: () => boolean;
}): PriceOf {
  const known = new Map<string, { trades: Trade[]; windowMs: number; mark: number }>();
  return (stockId) => {
    const trades = deps.recentTrades(stockId);
    const windowMs = deps.isClosed() ? FINAL_MARK_WINDOW_MS : MARK_WINDOW_MS;
    const last = known.get(stockId);
    if (last && last.trades === trades && last.windowMs === windowMs) return last.mark;
    const mark = markOf(trades, deps.openingPrice(stockId), windowMs);
    known.set(stockId, { trades, windowMs, mark });
    return mark;
  };
}

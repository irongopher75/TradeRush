import { MARK_MIN_SHARES, MARK_WINDOW_MS, RECENT_TRADES_LIMIT } from "./constants.js";
import type { Trade } from "./types.js";

/**
 * What one share counts for in wealth and risk: the average price, weighted by shares, over the
 * window before the company's last trade. A window with too few shares is made up from older trades,
 * then from the opening price, so one small trade cannot set what everybody is worth. It moves only
 * when the company trades, so it stands still through a break. The server and every screen work it
 * out here from the same trades (oldest first), so they agree without sending it.
 */
export function markOf(
  trades: Pick<Trade, "price" | "quantity" | "executedAt">[],
  openingPrice: number,
  windowMs = MARK_WINDOW_MS,
): number {
  const newestFirst = trades.slice(-RECENT_TRADES_LIMIT).reverse();
  const last = newestFirst[0];
  if (!last) return openingPrice;
  let shares = 0;
  let value = 0;
  for (const { price, quantity, executedAt } of newestFirst) {
    const missing = Math.max(0, MARK_MIN_SHARES - shares);
    const counted = last.executedAt - executedAt < windowMs ? quantity : Math.min(quantity, missing);
    if (counted === 0) break;
    shares += counted;
    value += counted * price;
  }
  const padding = Math.max(0, MARK_MIN_SHARES - shares);
  return Math.round(((value + padding * openingPrice) / (shares + padding)) * 100) / 100;
}

import type { PriceBand } from "@trade-rush/shared";
import { BREAKER_MOVE, BREAKER_WINDOW_MS } from "../../config/constants.js";

export interface BreakerTrade {
  price: number;
  at: number;
}

/** One stock's trades of the last 2 minutes, oldest first; anchor: the last price before them. */
export interface BreakerWindow {
  trades: BreakerTrade[];
  anchor: number;
}

const MOVE_PERCENT = Math.round(BREAKER_MOVE * 100);
const toPaise = (amount: number) => Math.round(amount * 100);

export function openWindow(lastPrice: number): BreakerWindow {
  return { trades: [], anchor: lastPrice };
}

/** True when price is at least BREAKER_MOVE away from reference, compared in whole paise. */
export function isBreach(price: number, reference: number): boolean {
  const ref = toPaise(reference);
  return Math.abs(toPaise(price) - ref) * 100 >= ref * MOVE_PERCENT;
}

/** Drops trades 2 minutes old or older; the newest one dropped becomes the anchor. */
function prune(window: BreakerWindow, now: number): BreakerWindow {
  const kept = window.trades.findIndex((trade) => now - trade.at < BREAKER_WINDOW_MS);
  const cut = kept === -1 ? window.trades.length : kept;
  if (cut === 0) return window;
  return { trades: window.trades.slice(cut), anchor: window.trades[cut - 1]!.price };
}

const referenceOf = (window: BreakerWindow) => window.trades[0]?.price ?? window.anchor;

/**
 * The prices an order may name now: BREAKER_MOVE either side of the window's reference, rounded
 * outwards to whole paise so that a trade at either edge always trips the breaker.
 */
export function priceBand(window: BreakerWindow, now: number): PriceBand {
  const ref = toPaise(referenceOf(prune(window, now)));
  return {
    min: Math.floor((ref * (100 - MOVE_PERCENT)) / 100) / 100,
    max: Math.ceil((ref * (100 + MOVE_PERCENT)) / 100) / 100,
  };
}

/** Adds trades in order; breached when any trade is >= BREAKER_MOVE from the reference (oldest in-window trade, else anchor). */
export function recordTrades(
  window: BreakerWindow,
  trades: BreakerTrade[],
  now: number,
): { window: BreakerWindow; breached: boolean } {
  let next = prune(window, now);
  let breached = false;
  for (const trade of trades) {
    breached ||= isBreach(trade.price, referenceOf(next));
    next = prune({ trades: [...next.trades, trade], anchor: next.anchor }, now);
  }
  return { window: next, breached };
}

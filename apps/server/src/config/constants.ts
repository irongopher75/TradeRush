export { MAX_ORDER_PRICE, MAX_ORDER_QUANTITY, ORDER_NOT_OPEN } from "@trade-rush/shared";
/** Trades per stock replayed to a client when it (re)subscribes. */
export const RECENT_TRADES_LIMIT = 50;
/** How often a closed market is checked for the organizer's opening command. */
export const MARKET_POLL_MS = 2000;
/** A market state read with no answer in this long is abandoned and retried. */
export const MARKET_READ_TIMEOUT_MS = 5000;

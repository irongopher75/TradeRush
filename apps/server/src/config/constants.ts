export {
  MAX_ORDER_PRICE,
  MAX_ORDER_QUANTITY,
  ORDER_NOT_OPEN,
  ORDER_TTL_MS,
} from "@trade-rush/shared";
export const ORDER_TOO_LATE =
  "Your order took too long to reach the market, so it was not placed. Try again.";
/** Socket.IO's heartbeat. A dead link is noticed within the two together. */
export const SOCKET_PING_INTERVAL_MS = 5000;
export const SOCKET_PING_TIMEOUT_MS = 8000;
/** Trades per stock replayed to a client when it (re)subscribes. */
export const RECENT_TRADES_LIMIT = 50;
/** How often a closed market is checked for the organizer's opening command. */
export const MARKET_POLL_MS = 2000;
/** A market state read with no answer in this long is abandoned and retried. */
export const MARKET_READ_TIMEOUT_MS = 5000;

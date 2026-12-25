export {
  BORROW_CLOSED,
  CALL_TARGET_RATIO,
  HALT_MS,
  INTEREST_RATE,
  LOAN_LIMIT,
  MAINTENANCE_RATIO,
  MANUAL_HALT_MAX_MINUTES,
  MAX_ORDER_PRICE,
  MAX_ORDER_QUANTITY,
  ORDER_NOT_OPEN,
  SHORT_LIMIT,
  shortLimitMessage,
} from "@trade-rush/shared";
/** Socket.IO's heartbeat. A dead link is noticed within the two together. */
export const SOCKET_PING_INTERVAL_MS = 5000;
export const SOCKET_PING_TIMEOUT_MS = 8000;
/** Trades per stock replayed to a client when it (re)subscribes. */
export const RECENT_TRADES_LIMIT = 300;
/** The most trades `GET /api/trades/:stockId` returns, for a chart's history beyond the socket's recent ones. */
export const TRADE_HISTORY_LIMIT = 5000;
/** How often a closed market is checked for the organizer's opening command. */
export const MARKET_POLL_MS = 2000;
/** A market state read with no answer in this long is abandoned and retried. */
export const MARKET_READ_TIMEOUT_MS = 5000;
/** A circuit breaker trips on a move of this fraction within the window. */
export const BREAKER_MOVE = 0.1;
export const BREAKER_WINDOW_MS = 120_000;
export const MARGIN_CHECK_MS = 5000;
export const MAX_CALL_ROUNDS = 5;
/** Steps one team's call may take in one round; a guard, the rules end sooner. */
export const MAX_CALL_STEPS = 20;
/** Margin call notices are re-sent on connect for 10 minutes. */
export const MARGIN_NOTICE_KEEP_MS = 600_000;
export const BOT_TICK_MS = 5000;
export const BOT_ORDER_SHARE = 0.005;
export const BOT_SIGNAL_MOVE = 0.01;
export const BOT_SIGNAL_WINDOW_MS = 60_000;
export const BOT_QUIET_MS = 90_000;
export const BOT_QUOTE_SPREAD = 0.005;
/** Each bot starts with (teams / BOT_TEAMS_PER_START) team starts. */
export const BOT_TEAMS_PER_START = 10;
export const BOT_IDS = { momentum: "market-bot-momentum", contrarian: "market-bot-contrarian" } as const;
export const BOT_NAMES = { momentum: "Market bot (Momentum)", contrarian: "Market bot (Contrarian)" } as const;
/** EventLog types this phase writes; the feed reads only FeedType rows. */
export const LEDGER_EVENTS = [
  "loan",
  "repay",
  "interest",
  "margin_call",
  "margin_switch",
  "bots_switch",
  "checkpoint",
  "registration_switch",
  "halt",
  "resume",
  "break",
  "merge",
  "split",
  "round",
  "suspend",
  "reinstate",
] as const;
/** How often the round clock looks at the time, and the longest a running round goes without saving its elapsed time. */
export const ROUND_TICK_MS = 1000;
export const ROUND_SAVE_MS = 10_000;
export type LedgerEventType = (typeof LEDGER_EVENTS)[number];

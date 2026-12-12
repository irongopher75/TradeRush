export const STARTING_CASH = 80000;
/** Shares of each company granted at registration. */
export const STARTER_SHARES = 20;
/** Cash plus starter shares at their opening prices. */
export const STARTING_VALUE = 100000;
export const PIN_LENGTH = 6;
export const TEAM_NAME_MIN = 2;
export const TEAM_NAME_MAX = 24;
export const MAX_ORDER_QUANTITY = 1_000_000;
export const MAX_ORDER_PRICE = 1_000_000;
/** Why a cancel is refused when the order has already filled or gone. */
export const ORDER_NOT_OPEN = "No open order to cancel.";
/** Money as refusals show it: Indian grouping with paise, e.g. 1,00,000.00. */
export const money = (amount: number): string =>
  amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Why a limit order is refused that would reach its sender's own resting order at `price`. */
export const selfCrossMessage = (price: number): string =>
  `This would cross your own order at ₹${money(price)} — cancel that one first.`;
export const NAME_TAKEN = "This name is taken. Enter its PIN to log in, or choose another name.";
export const FEED_HEADLINE_MAX = 140;
export const FEED_BODY_MAX = 500;
export const FEED_RECENT_LIMIT = 50;
export const ORGANIZER_PASSPHRASE_MIN = 12;
export const ORGANIZER_PASSPHRASE_MAX = 128;
/** Prefixes an organizer's stored team code. A colon cannot occur in a participant's name. */
export const ORGANIZER_PREFIX = "organizer:";
export const LOAN_LIMIT = STARTING_VALUE;
export const INTEREST_RATE = 0.02;
export const SHORT_LIMIT = 50_000;
export const MAINTENANCE_RATIO = 1.5;
export const CALL_TARGET_RATIO = 1.75;
/** At or below this the Bank card uses the warning colour. */
export const RISK_WARN_RATIO = 2;
export const HALT_MS = 60_000;
export const MANUAL_HALT_MAX_MINUTES = 180;
export const BOT_NAME_PREFIX = "Market bot";
export const BORROW_CLOSED = "Borrowing opens in a later round.";
/** Why a short sale is refused for its size; the web ticket shows the same words before sending. */
export const shortLimitMessage = (allowance: number): string =>
  allowance > 0
    ? `This short sale is over your limit. You can short about ₹${money(allowance)} more.`
    : `You have used your ₹${money(SHORT_LIMIT)} short-sale limit. Buy back a short to free some.`;
export const GROUP_MAX_MEMBERS = 5;
/** No ledger may hold more than this share of a company's float. */
export const FLOAT_CAP = 0.25;
/** The cap never drops below this many shares, so small dry runs can still trade. */
export const FLOAT_CAP_MIN = 40;
export const BREAK_MESSAGE = "The market is on a break.";
export const captainOnlyMessage = (captain: string): string => `Only ${captain} can trade for this group.`;
export const floatCapMessage = (quantity: number, room: number): string =>
  `You cannot buy ${quantity} shares: no team may hold more than ${FLOAT_CAP * 100}% of a company. You can buy ${room} more.`;
/** The word an organizer types to open the market, and to charge interest. */
export const OPEN_WORD = "OPEN";
export const INTEREST_WORD = "INTEREST";
/** The most often the organizer snapshot is pushed. */
export const ORGANIZER_STATE_MS = 1000;

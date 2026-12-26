import type { FeatureKey, RoundState } from "./types.js";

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
/** The latest trades the server keeps in memory for each company, and sends to a screen that connects. */
export const RECENT_TRADES_LIMIT = 300;
/** How far back a mark (`markOf`) looks from the last trade: while the market runs, and at the closing bell. */
export const MARK_WINDOW_MS = 2 * 60_000;
export const FINAL_MARK_WINDOW_MS = 5 * 60_000;
/** The fewest shares a mark rests on: a good part of one purse, and a small part of a company. */
export const MARK_MIN_SHARES = 100;
export const ORGANIZER_PASSPHRASE_MIN = 12;
export const ORGANIZER_PASSPHRASE_MAX = 128;
/** Prefixes an organizer's stored team code. A colon cannot occur in a participant's name. */
export const ORGANIZER_PREFIX = "organizer:";
export const LOAN_LIMIT = STARTING_VALUE;
/** Every loan is a write of its own, so tiny ones cost more than they are worth. */
export const MIN_LOAN = 100;
export const minLoanMessage = `The smallest loan is ₹${money(MIN_LOAN)}.`;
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
/** A team may send at most this many orders, loan and group requests in any window of this length, whoever sends them. */
export const ORDER_RATE_MAX = 5;
export const ORDER_RATE_WINDOW_MS = 2000;
/** And this many messages of any kind in the same window: far more than the web app ever sends. */
export const MESSAGE_RATE_MAX = 40;
/** A move of this fraction within the breaker's window halts a company, and no order may go past it. */
export const BREAKER_MOVE = 0.1;
export interface PriceBand {
  min: number;
  max: number;
}
export const priceBandMessage = ({ min, max }: PriceBand): string =>
  `Set a price from ₹${money(min)} to ₹${money(max)}. Orders must be within ${BREAKER_MOVE * 100}% of the recent price.`;
export const RATE_LIMITED_MESSAGE = "You are going too fast. Wait a moment and try again.";
export const BREAK_MESSAGE = "The market is on a break.";
export const captainDecidesMessage = (captain: string): string => `Only ${captain} can merge or split for this group.`;
export const floatCapMessage = (quantity: number, room: number): string =>
  `You cannot buy ${quantity} shares: no team may hold more than ${FLOAT_CAP * 100}% of a company. You can buy ${room} more.`;
/** The word an organizer types to open the market, and to charge interest. */
export const OPEN_WORD = "OPEN";
export const INTEREST_WORD = "INTEREST";
/** The most often the organizer snapshot is pushed. */
export const ORGANIZER_STATE_MS = 1000;
/** The word an organizer types to skip a step, close the market, or override a lock. */
export const SKIP_WORD = "SKIP";
export const BACK_WORD = "BACK";
export const RESTART_WORD = "RESTART";
/** Typed by the organizer to suspend a team. */
export const SUSPEND_WORD = "SUSPEND";
export const SUSPENDED_MESSAGE = "Your team has been suspended by the organizers. Ask them to reinstate it.";
export const CLOSE_WORD = "CLOSE";
export const OVERRIDE_WORD = "OVERRIDE";
/** The word an organizer types to end the current session early. */
export const END_SESSION_WORD = "END";
export const ROUND_SESSIONS = 3;
export const ROUND_BLOCKS = 3;
export const ROUND_BLOCK_MS = 18 * 60_000;
export const ROUND_BREAK_MS = 3 * 60_000;
export const ROUND_INTERMISSION_MS = 12 * 60_000;
/** The most a step can be lengthened by extending, in total. */
export const ROUND_EXTEND_MAX_MS = 15 * 60_000;
/** Printed on each attendee's card; one code registers one team. */
export const JOIN_CODE_LENGTH = 8;
export const JOIN_CODE_REFUSED = "This join code is not valid or has already been used. Check your card, or ask an organizer.";
/** A code as it is stored, however its reader typed it. */
export const normalizeJoinCode = (typed: string): string => typed.replace(/[\s-]/g, "").toUpperCase();
export const REGISTRATION_PAUSED_MESSAGE = "Registration is paused. Ask an organizer.";
export const ROUND_WAITING_MESSAGE = "Trading opens when the round starts.";
export const PAUSED_MESSAGE = "Trading is paused by the organizers.";
/** After the closing bell every order is refused with this. */
export const CLOSED_MESSAGE = "The market has closed.";
/** Why every order is refused in this phase of the round: they are taken only while it runs. */
export const roundRefusal = (phase: RoundState["phase"]): string | undefined =>
  ({ waiting: ROUND_WAITING_MESSAGE, running: undefined, paused: PAUSED_MESSAGE, ended: CLOSED_MESSAGE })[phase];
/** The session each gated feature opens in. Plain news is always open and is not listed. */
export const FEATURE_OPENS_IN: Record<FeatureKey, 2 | 3> = {
  rumours: 2,
  dividends: 2,
  loans: 3,
  shorting: 3,
  mergers: 3,
};
const FEATURE_NAMES: Record<FeatureKey, string> = {
  rumours: "Rumours are",
  dividends: "Dividends are",
  loans: "Loans are",
  shorting: "Short selling is",
  mergers: "Mergers are",
};
/** Why a feature is refused before its session; distinct from halt, break and margin-off wording. */
export const lockedMessage = (feature: FeatureKey, session: 1 | 2 | 3): string =>
  `${FEATURE_NAMES[feature]} not available until Session ${session}.`;
/**
 * A sell past the free shares while short selling is locked. `free` is the holding less what the
 * team's open sell orders already offer.
 */
export const shortLockedSellMessage = (free: number): string => {
  const count = free > 0 ? `${free.toLocaleString("en-IN")} ${free === 1 ? "share" : "shares"}` : "no shares";
  return `You have ${count} free to sell. Shares in your open sell orders are not free. Selling more would be short selling, which opens in Session ${FEATURE_OPENS_IN.shorting}.`;
};

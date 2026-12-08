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
/**
 * How long an order may take to be executed. Shorter than the client's wait for a reply, so an
 * order is not placed after its sender has been told that nothing came back.
 */
export const ORDER_TTL_MS = 7000;
export const NAME_TAKEN = "This name is taken. Enter its PIN to log in, or choose another name.";

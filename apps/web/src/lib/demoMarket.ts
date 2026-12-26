import {
  BREAKER_MOVE,
  COMPANIES,
  FEATURE_OPENS_IN,
  HALT_MS,
  ORDER_RATE_MAX,
  ORDER_RATE_WINDOW_MS,
  STARTER_SHARES,
  STARTING_CASH,
  markOf,
  type Order,
  type Risk,
  type Trade,
} from "@trade-rush/shared";
import { formatRupees } from "./format";
import { prefersReducedMotion } from "./motion";

type Side = Order["side"];

/** One share waiting at a price. */
export interface DemoOrder {
  id: number;
  mine: boolean;
}

export interface DemoLevel {
  price: number;
  /** Null where nobody waits: at the last price. */
  side: Side | null;
  /** The front of the queue comes first. */
  orders: DemoOrder[];
}

export interface DemoFill {
  /** The waiting order that was taken. */
  id: number;
  level: number;
  resting: Side;
  by: "you" | "bot";
}

export interface DemoChange {
  /** In the order they traded. */
  fills: DemoFill[];
  /** A whole new book, rather than a change to the one on screen. */
  opening: boolean;
}

export interface DemoLine {
  id: number;
  text: string;
}

export interface DemoSnapshot {
  company: number;
  companies: { name: string; about: string; price: number }[];
  price: number;
  /** Where the last trade was, in `levels`. */
  at: number;
  /** Lowest price first. */
  levels: DemoLevel[];
  haltLow: number;
  haltHigh: number;
  halted: boolean;
  shares: number;
  /** Shares not promised to a waiting sell order. */
  freeShares: number;
  cash: number;
  netValue: number;
  limitPrice: number;
  /** What happened, the latest first. */
  log: DemoLine[];
  /** The latest was a bot trading by itself, not an answer to something you did. */
  unasked: boolean;
}

/** One price is 1% of the opening price from the next. */
const LEVELS = 23;
const MIDDLE = (LEVELS - 1) / 2;
const HALT_AT = BREAKER_MOVE * 100;
export const DEMO_ORDER_SIZE = 5;
/** How far below the last price the limit button offers to buy. */
const LIMIT_STEPS = 2;
const MAX_QUEUE = 12;
const LOG_LINES = 3;
const REFILL_MS = 420;
const MOMENTUM_BOT_MS = 1300;
const CONTRARIAN_BOT_MS = 2900;
const QUIET_CHECK_MS = 1000;
const QUIET_MS = 6500;

export const HALT_RULE = `A ${HALT_AT}% move within 2 minutes stops trading in that stock for ${HALT_MS / 1000} seconds.`;
const NONE_TO_SELL = `You have none left to sell. Short selling opens in Session ${FEATURE_OPENS_IN.shorting}.`;
const TOO_FAST = `Refused. A team can send ${ORDER_RATE_MAX} orders in ${ORDER_RATE_WINDOW_MS / 1000} seconds and no more.`;

/** How many wait next to the price and how fast that grows: a riskier company has fewer, and moves faster. */
const DEPTH: Record<Risk, { near: number; slope: number }> = {
  high: { near: 2, slope: 0.72 },
  medium: { near: 3, slope: 0.62 },
  low: { near: 5, slope: 0.46 },
};

interface Account {
  shares: number;
  at: number;
  trades: Pick<Trade, "price" | "quantity" | "executedAt">[];
}

const paise = (amount: number) => Math.round(amount * 100) / 100;

/**
 * A pretend market for the page a visitor lands on. It keeps the real rules where they can be felt:
 * best price first, earlier order first, a halt at 10%, the order limit, the average price behind
 * net value, and the two bots. It knows nothing of the page, and sends nothing to the server.
 */
export class DemoMarket {
  private company = 0;
  private accounts: Account[] = [];
  private cash = 0;
  private levels: DemoLevel[] = [];
  private halted = false;
  private log: DemoLine[] = [];
  private unasked = false;
  private sentAt: number[] = [];
  private nextId = 1;
  private lastTradeAt = 0;
  private filledAt: number | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private quietCheck?: ReturnType<typeof setInterval>;
  private onChange: (snapshot: DemoSnapshot, change: DemoChange) => void = () => {};
  private isWatched = () => true;

  constructor() {
    this.reset();
    const { name } = this.listed;
    this.say(
      `Buy ${DEMO_ORDER_SIZE} and ${name} gets dearer. Sell ${DEMO_ORDER_SIZE} and it gets cheaper.`,
    );
    this.say("The market is open. Nobody has traded yet.");
  }

  start(
    onChange: (snapshot: DemoSnapshot, change: DemoChange) => void,
    isWatched: () => boolean,
  ): void {
    this.onChange = onChange;
    this.isWatched = isWatched;
    this.lastTradeAt = Date.now();
    this.emit([], true);
    this.quietCheck = setInterval(() => this.whenQuiet(), QUIET_CHECK_MS);
  }

  stop(): void {
    clearInterval(this.quietCheck);
    this.clearTimers();
  }

  /** Buys or sells at the best prices waiting. */
  order(side: Side): void {
    if (this.halted || this.isTooFast()) return;
    let size = DEMO_ORDER_SIZE;
    if (side === "sell") {
      size = Math.min(size, this.freeShares);
      if (size === 0) return this.tell(NONE_TO_SELL);
    } else if (this.freeCash < this.priceAt(this.at + LIMIT_STEPS) * size) {
      return this.tell(`Not enough cash for ${size} more.`);
    }

    this.clearTimers();
    this.refill();
    const from = this.at;
    const fills = this.match(side, size, "you");
    const did = `You ${side === "buy" ? "bought" : "sold"} ${fills.length}`;
    this.say(
      this.at === from
        ? `${did} at ${this.priceText()}.`
        : `${did}. ${this.listed.name} went from ${this.priceText(from)} to ${this.priceText()}.`,
    );
    this.settle();

    if (this.at !== from) {
      const [momentum, contrarian]: Side[] = this.at > from ? ["buy", "sell"] : ["sell", "buy"];
      this.later(MOMENTUM_BOT_MS, () =>
        this.bot(momentum!, 2, "The momentum bot saw the move and"),
      );
      this.later(CONTRARIAN_BOT_MS, () =>
        this.bot(contrarian!, 3, "The contrarian bot took the other side and"),
      );
    }
    this.emit(fills);
  }

  /** One share at a named price: it joins the back of the queue. */
  limitOrder(index = this.limitIndex): void {
    const level = this.levels[index];
    if (this.halted || !level || index === this.at) return;
    const side = index < this.at ? "buy" : "sell";
    if (this.isTooFast()) return;
    // Straight after a trade the other teams have not made their new offers yet.
    this.refill();
    if (side === "sell" && this.freeShares === 0) return this.tell(NONE_TO_SELL);
    if (side === "buy" && this.freeCash < level.price)
      return this.tell("Not enough cash for 1 more.");

    const ahead = level.orders.length;
    level.orders.push(this.newOrder(true));
    this.lastTradeAt = Date.now();
    this.tell(
      `Your order to ${side} 1 at ${this.priceText(index)} is waiting, with ${ahead} ahead of it.`,
    );
  }

  choose(index: number): void {
    if (index === this.company && !this.halted) return;
    this.clearTimers();
    if (this.halted) {
      this.halted = false;
      this.at = MIDDLE;
    }
    this.company = index;
    this.open(`${this.listed.name} is open at ${this.priceText()}.`);
  }

  /** Ends a halt, back at the opening price with a new account. */
  reopen(): void {
    this.clearTimers();
    this.reset();
    this.open(`Reopened at ${this.priceText()}, and your account is reset.`);
  }

  snapshot = (): DemoSnapshot => ({
    company: this.company,
    companies: COMPANIES.map(({ name, sector, risk }, index) => ({
      name,
      about: `${sector}, ${risk} risk`,
      price: this.priceAt(this.accounts[index]!.at, index),
    })),
    price: this.priceAt(this.at),
    at: this.at,
    levels: this.levels.map((level) => ({ ...level, orders: [...level.orders] })),
    haltLow: MIDDLE - HALT_AT,
    haltHigh: MIDDLE + HALT_AT,
    halted: this.halted,
    shares: this.account.shares,
    freeShares: this.freeShares,
    cash: this.cash,
    netValue: this.accounts.reduce(
      (sum, { shares, trades }, index) =>
        sum + shares * markOf(trades, COMPANIES[index]!.openingPrice),
      this.cash,
    ),
    limitPrice: this.priceAt(this.limitIndex),
    log: this.log,
    unasked: this.unasked,
  });

  private get listed() {
    return COMPANIES[this.company]!;
  }

  private get account() {
    return this.accounts[this.company]!;
  }

  private get at() {
    return this.account.at;
  }

  private set at(index: number) {
    this.account.at = index;
  }

  private get limitIndex() {
    return Math.max(0, this.at - LIMIT_STEPS);
  }

  private get freeShares() {
    return this.account.shares - this.waitingOrders("sell").length;
  }

  private get freeCash() {
    return this.waitingOrders("buy").reduce((left, price) => left - price, this.cash);
  }

  /** The prices of your own waiting orders on one side. */
  private waitingOrders(side: Side): number[] {
    return this.levels
      .filter((level) => level.side === side)
      .flatMap(({ price, orders }) => orders.filter(({ mine }) => mine).map(() => price));
  }

  private priceAt(index: number, company = this.company): number {
    return paise(COMPANIES[company]!.openingPrice * (1 + (index - MIDDLE) / 100));
  }

  private priceText(index = this.at): string {
    return formatRupees(this.priceAt(index));
  }

  private newOrder(mine = false): DemoOrder {
    return { id: this.nextId++, mine };
  }

  private reset(): void {
    this.cash = STARTING_CASH;
    this.accounts = COMPANIES.map(() => ({ shares: STARTER_SHARES, at: MIDDLE, trades: [] }));
    this.halted = false;
    this.sentAt = [];
    this.fillLevels();
  }

  private open(text: string): void {
    this.fillLevels();
    this.lastTradeAt = Date.now();
    this.log = [];
    this.say(text);
    this.emit([], true);
  }

  private sideOf(index: number): Side | null {
    if (index === this.at) return null;
    return index < this.at ? "buy" : "sell";
  }

  private depthAt(index: number): number {
    const { near, slope } = DEPTH[this.listed.risk];
    const uneven = Math.sin(index * 7.3 + this.company * 2.1) * 0.7;
    const depth = Math.round(near + (Math.abs(index - this.at) - 1) * slope + uneven);
    return Math.max(1, Math.min(MAX_QUEUE, depth));
  }

  private fillLevels(): void {
    this.levels = Array.from({ length: LEVELS }, (_, index) => {
      const side = this.sideOf(index);
      const depth = side ? this.depthAt(index) : 0;
      return {
        price: this.priceAt(index),
        side,
        orders: Array.from({ length: depth }, () => this.newOrder()),
      };
    });
  }

  /** The other teams make new offers around the new price. */
  private refill(): void {
    this.levels.forEach((level, index) => {
      const side = this.sideOf(index);
      if (!side) {
        // Whoever was next at the last price still waits there.
        if (level.orders.length === 0) level.side = null;
        return;
      }
      if (level.side !== side) {
        level.side = side;
        level.orders = [];
      }
      const depth = this.depthAt(index);
      while (level.orders.length < depth) level.orders.push(this.newOrder());
      for (let i = level.orders.length - 1; i >= 0 && level.orders.length > depth + 1; i--) {
        if (!level.orders[i]!.mine) level.orders.splice(i, 1);
      }
    });
    this.emit();
  }

  /** Best price first and, at one price, whoever has waited longest. */
  private match(side: Side, size: number, by: DemoFill["by"]): DemoFill[] {
    const step = side === "buy" ? 1 : -1;
    const resting = side === "buy" ? "sell" : "buy";
    const fills: DemoFill[] = [];
    this.filledAt = null;

    for (let i = this.at; fills.length < size && this.levels[i] && !this.halted; i += step) {
      const { price, side: waiting, orders } = this.levels[i]!;
      let traded = false;
      while (waiting === resting && orders.length > 0 && fills.length < size) {
        const order = orders.shift()!;
        // Never a trade with yourself.
        if (order.mine && by === "you") continue;
        const yours = by === "you" ? side : order.mine ? resting : null;
        if (yours) {
          const sign = yours === "buy" ? 1 : -1;
          this.account.shares += sign;
          this.cash = paise(this.cash - sign * price);
        }
        if (order.mine) this.filledAt = i;
        this.account.trades.push({ price, quantity: 1, executedAt: Date.now() });
        fills.push({ id: order.id, level: i, resting, by });
        this.at = i;
        traded = true;
      }
      if (traded && Math.abs(i - MIDDLE) >= HALT_AT) this.halted = true;
    }
    this.lastTradeAt = Date.now();
    return fills;
  }

  /** What follows a trade: your own order filled, a halt, or new offers. */
  private settle(): void {
    if (this.filledAt !== null) {
      this.say(`Your limit order filled at ${this.priceText(this.filledAt)}.`);
    }
    if (this.halted) {
      this.clearTimers();
      this.say(`Halted at ${this.priceText()}. ${HALT_RULE}`);
      return;
    }
    this.later(prefersReducedMotion() ? 0 : REFILL_MS, () => this.refill());
  }

  private bot(side: Side, size: number, lead: string, unasked = false): void {
    this.refill();
    const fills = this.match(side, size, "bot");
    this.say(
      `${lead} ${side === "buy" ? "bought" : "sold"} ${fills.length} at ${this.priceText()}.`,
      unasked,
    );
    this.settle();
    this.emit(fills);
  }

  private whenQuiet(): void {
    if (this.halted || prefersReducedMotion() || !this.isWatched()) return;
    if (Date.now() - this.lastTradeAt < QUIET_MS) return;
    // Drifts back towards the opening price.
    const chanceToBuy = 0.5 + (MIDDLE - this.at) * 0.07;
    const side = Math.random() < chanceToBuy ? "buy" : "sell";
    this.bot(side, 1, "The stock went quiet, so a bot", true);
  }

  private isTooFast(): boolean {
    const now = Date.now();
    this.sentAt = this.sentAt.filter((at) => now - at < ORDER_RATE_WINDOW_MS);
    if (this.sentAt.length >= ORDER_RATE_MAX) {
      this.tell(TOO_FAST);
      return true;
    }
    this.sentAt.push(now);
    return false;
  }

  private say(text: string, unasked = false): void {
    this.unasked = unasked;
    if (this.log[0]?.text === text) return;
    this.log = [{ id: this.nextId++, text }, ...this.log].slice(0, LOG_LINES);
  }

  private tell(text: string): void {
    this.say(text);
    this.emit();
  }

  private later(ms: number, run: () => void): void {
    this.timers.push(
      setTimeout(() => {
        if (!this.halted) run();
      }, ms),
    );
  }

  private clearTimers(): void {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  private emit(fills: DemoFill[] = [], opening = false): void {
    this.onChange(this.snapshot(), { fills, opening });
  }
}

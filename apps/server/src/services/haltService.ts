import { randomUUID } from "node:crypto";
import type { Company, FeedItem, Halt, HaltsSnapshot, HaltUpdate, PriceBand } from "@trade-rush/shared";
import { BREAKER_MOVE, BREAKER_WINDOW_MS, HALT_MS, MANUAL_HALT_MAX_MINUTES } from "../config/constants.js";
import type { Write } from "../db/repositories/saveWrite.js";
import type { PriceOf } from "../domain/bank/margin.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import type { Trade } from "../domain/engine/types.js";
import { openWindow, priceBand, recordTrades, type BreakerWindow } from "../domain/regulator/circuitBreaker.js";
import { FeedRejected } from "../domain/market/news.js";
import type { FeedService } from "./feedService.js";
import type { SubmitOrderResult } from "./orderService.js";
import type { RequestMemory } from "./requestMemory.js";
import type { WriteQueue } from "./writeQueue.js";

const MINUTE_MS = 60_000;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * The Regulator's circuit breakers and the organizers' halts. Each stock keeps a window of its last
 * 2 minutes of trades; a trade BREAKER_MOVE or more from the window's reference halts the stock for
 * HALT_MS once the order that made it is complete. A halt refuses every new order in the stock
 * (`OrderRules.assertTradable`), whoever sends it; cancels are always allowed. Halts are memory
 * only: a restart resumes trading.
 */
export class HaltService {
  private windows = new Map<string, BreakerWindow>();
  private halts = new Map<string, { halt: Halt; timer?: NodeJS.Timeout }>();
  private companies: ReadonlyMap<string, Company>;
  private listeners: ((updates: HaltUpdate[], item: FeedItem) => void)[] = [];
  private now: () => number;

  constructor(
    private deps: {
      companies: Company[];
      priceOf: PriceOf;
      /** At boot, each stock's recent trades, oldest first, so its window continues across a restart. */
      recentTrades?: (stockId: string) => Trade[];
      feed: FeedService;
      writes: WriteQueue<Write>;
      requests: RequestMemory;
      now?: () => number;
    },
  ) {
    this.now = deps.now ?? Date.now;
    this.companies = new Map(deps.companies.map((company) => [company.id, company]));
    const cutoff = this.now() - BREAKER_WINDOW_MS;
    for (const company of deps.companies) {
      const trades = deps.recentTrades?.(company.id) ?? [];
      const older = trades.filter((trade) => trade.executedAt <= cutoff);
      const anchor = trades.length === 0 ? deps.priceOf(company.id) : (older.at(-1)?.price ?? company.openingPrice);
      const recent = trades.slice(older.length).map(({ price, executedAt }) => ({ price, at: executedAt }));
      // A breach before the restart is not halted again: a restart resumes trading.
      this.windows.set(company.id, recordTrades(openWindow(anchor), recent, this.now()).window);
    }
  }

  /** Throws OrderRejected while the stock is halted, saying until when. */
  assertTradable(stockId: string): void {
    const halt = this.halts.get(stockId)?.halt;
    if (!halt) return;
    const name = this.companies.get(stockId)?.name ?? "this company";
    if (halt.until === null) throw new OrderRejected(`Trading in ${name} is halted by the organizers until they resume it.`);
    const seconds = Math.max(1, Math.ceil((halt.until - this.now()) / 1000));
    throw new OrderRejected(`Trading in ${name} is halted. It resumes in ${plural(seconds, "second")}.`);
  }

  /** The prices an order in the stock may name now, from the reference its breaker measures against. */
  priceBand(stockId: string): PriceBand {
    return priceBand(this.window(stockId), this.now());
  }

  private window(stockId: string): BreakerWindow {
    return this.windows.get(stockId) ?? openWindow(this.deps.priceOf(stockId));
  }

  /** The `onExecuted` listener: a breach halts the stock now, after the order that made it. */
  recordTrades({ order, trades }: SubmitOrderResult): void {
    if (trades.length === 0) return;
    const { stockId } = order;
    const now = this.now();
    const recorded = recordTrades(this.window(stockId), trades.map(({ trade }) => ({ price: trade.price, at: now })), now);
    this.windows.set(stockId, recorded.window);
    // Never over an organizer's halt; an automatic one cannot trade into another.
    if (!recorded.breached || this.halts.has(stockId)) return;
    const company = this.companies.get(stockId);
    const halt: Halt = { stockId, until: now + HALT_MS, reason: "breaker" };
    this.start(halt);
    this.push("halt", { stockId, reason: "breaker", until: halt.until });
    this.announce([this.update(halt)], `Trading in ${label(company, stockId)} is halted for ${plural(HALT_MS / 1000, "second")} after a ${Math.round(BREAKER_MOVE * 100)}% move.`, stockId);
  }

  /**
   * An organizer's halt or resume of one company (`stockId`) or all (no `stockId`). A halt replaces
   * any halt; `minutes` absent halts until resumed. Throws FeedRejected. A repeated request id
   * returns the first answer, not fresh, and does nothing.
   */
  halt(payload: unknown): { done: string; fresh: boolean } {
    return this.deps.requests.once("halt", payload, (requestId) => {
      const { action, stockId, minutes } = payload as Record<string, unknown>;
      if (action !== "halt" && action !== "resume") throw new FeedRejected("Choose halt or resume.");
      const company = stockId === undefined ? undefined : this.companies.get(stockId as string);
      if (stockId !== undefined && !company) throw new FeedRejected("No such company.");
      const ids = company ? [company.id] : [...this.companies.keys()];
      const what = company ? `${company.symbol} (${company.name})` : "all companies";
      const subject = company ? label(company, company.id) : "all companies";
      const scope = company?.id ?? "all";
      if (action === "resume") {
        const halted = ids.filter((id) => this.halts.has(id));
        if (halted.length === 0) throw new FeedRejected(company ? `${what} is not halted.` : "No company is halted.");
        const reason = this.halts.get(halted[0]!)!.halt.reason;
        this.push("resume", { stockId: scope, reason, until: null, requestId });
        this.announce(halted.map((id) => this.end(id)), `Trading in ${subject} has resumed.`, company?.id);
        return { done: `Resumed ${what}.` };
      }
      const until = parseMinutes(minutes);
      const halts = ids.map((id): Halt => ({ stockId: id, until: until && this.now() + until * MINUTE_MS, reason: "manual" }));
      for (const halt of halts) {
        this.clear(halt.stockId);
        this.start(halt);
      }
      const length = until ? ` for ${plural(until, "minute")}` : "";
      this.push("halt", { stockId: scope, reason: "manual", until: halts[0]!.until, requestId });
      this.announce(halts.map((halt) => this.update(halt)), `Trading in ${subject} is halted by the organizers${length}.`, company?.id);
      return { done: `Halted ${what}${until ? length : " until resumed"}.` };
    });
  }

  /** A restart: every halt is lifted and each breaker window starts again at the current price. */
  reset(): void {
    for (const stockId of [...this.halts.keys()]) this.clear(stockId);
    for (const stockId of this.companies.keys()) this.windows.set(stockId, openWindow(this.deps.priceOf(stockId)));
  }

  snapshot(): HaltsSnapshot {
    return { halts: [...this.halts.values()].map(({ halt }) => halt), serverNow: this.now() };
  }

  /** Each halt or resume: the stocks it changed, and the feed item that says so. */
  onChange(listener: (updates: HaltUpdate[], item: FeedItem) => void): void {
    this.listeners.push(listener);
  }

  /** Clears every timer (shutdown, tests). Halts already in place stay. */
  stop(): void {
    for (const entry of this.halts.values()) clearTimeout(entry.timer);
  }

  private start(halt: Halt): void {
    const timer = halt.until === null ? undefined : setTimeout(() => this.expire(halt.stockId), halt.until - this.now());
    this.halts.set(halt.stockId, { halt, timer });
  }

  /** A halt's time is up. */
  private expire(stockId: string): void {
    const { reason } = this.halts.get(stockId)!.halt;
    this.push("resume", { stockId, reason, until: null });
    this.announce([this.end(stockId)], `Trading in ${label(this.companies.get(stockId), stockId)} has resumed.`, stockId);
  }

  /** Lifts the halt and restarts the window from the last price. */
  private end(stockId: string): HaltUpdate {
    this.clear(stockId);
    this.windows.set(stockId, openWindow(this.deps.priceOf(stockId)));
    return { stockId, halt: null, serverNow: this.now() };
  }

  private update(halt: Halt): HaltUpdate {
    return { stockId: halt.stockId, halt, serverNow: this.now() };
  }

  private clear(stockId: string): void {
    clearTimeout(this.halts.get(stockId)?.timer);
    this.halts.delete(stockId);
  }

  /** Posts the feed item, then tells each listener; a listener's failure is logged and stops nothing. */
  private announce(updates: HaltUpdate[], headline: string, stockId?: string): void {
    const item = this.deps.feed.announce(headline, stockId);
    for (const listener of this.listeners) {
      try {
        listener(updates, item);
      } catch (error) {
        console.error("A halt listener failed:", error);
      }
    }
  }

  /** The ledger's record of a halt or resume: audit only, no cash or shares. */
  private push(type: "halt" | "resume", details: Record<string, unknown>): void {
    this.deps.writes.push({ feed: { item: { id: randomUUID(), type, postedAt: this.now(), details }, credits: [] } });
  }
}

const label = (company: Company | undefined, stockId: string) => (company ? `${company.name} (${company.symbol})` : stockId);

/** Whole minutes from 1 to MANUAL_HALT_MAX_MINUTES, or null for until resumed. */
function parseMinutes(minutes: unknown): number | null {
  if (minutes === undefined) return null;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > MANUAL_HALT_MAX_MINUTES) {
    throw new FeedRejected(`Halt for whole minutes from 1 to ${MANUAL_HALT_MAX_MINUTES}, or leave minutes out to halt until resumed.`);
  }
  return minutes;
}

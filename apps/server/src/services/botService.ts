import { randomUUID } from "node:crypto";
import { money, STARTER_SHARES, STARTING_CASH, type BotRow, type Company, type FeedItem, type OrderSide } from "@trade-rush/shared";
import { BOT_IDS, BOT_NAMES, BOT_SIGNAL_WINDOW_MS, BOT_TEAMS_PER_START, BOT_TICK_MS } from "../config/constants.js";
import * as entityRepo from "../db/repositories/entityRepo.js";
import type { Write } from "../db/repositories/saveWrite.js";
import type { PriceOf } from "../domain/bank/margin.js";
import { decide, type BotAction, type BotKind, type StockView } from "../domain/bots/strategy.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import type { Order } from "../domain/engine/types.js";
import { availableTo, roundMoney, type Entity } from "../domain/entities/entity.js";
import { FeedRejected } from "../domain/market/news.js";
import type { EntityService } from "./entityService.js";
import type { FeedService } from "./feedService.js";
import type { OrderService } from "./orderService.js";
import type { RequestMemory } from "./requestMemory.js";
import type { WriteQueue } from "./writeQueue.js";

export const BOT_NOTICE =
  "Two market bots, Momentum and Contrarian, trade alongside teams. They follow fixed rules, have no inside information, and cannot borrow or sell short.";

const KINDS: BotKind[] = ["momentum", "contrarian"];

/**
 * The two disclosed market bots. Their entities are created once, with fixed ids, when the server
 * first sees the market open; each tick, each bot decides at most one action (`domain/bots`) and
 * sends it as ordinary orders through `OrderService`, like a team. A bot never borrows or shorts
 * (the Bank refuses both for its id) and never trades a halted stock or a closed market (the order
 * path refuses, and the tick does not try). Ticks are synchronous, so they never overlap.
 */
export class BotService {
  private ids: Record<BotKind, string>;
  private random: () => number;
  private now: () => number;
  private switchOn = true;
  /** By kind, fixed once the bots are held: cash plus shares at opening prices. */
  private capital: Partial<Record<BotKind, number>> = {};
  private creating: Promise<FeedItem | null> | undefined;
  private startedAt: number;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  /** By stock, the price at each tick within the signal window, oldest first. */
  private samples = new Map<string, { at: number; price: number }[]>();
  /** The Momentum bot's last order side by stock, so its probes alternate. */
  private lastProbe: Record<string, OrderSide> = {};
  /** By kind, since the server started: what the organizer's bot view shows. */
  private stats: Record<BotKind, { placed: number; failedTicks: number; lastAt: number | null; last: string | null }> = {
    momentum: { placed: 0, failedTicks: 0, lastAt: null, last: null },
    contrarian: { placed: 0, failedTicks: 0, lastAt: null, last: null },
  };

  constructor(
    private deps: {
      orders: OrderService;
      entities: EntityService;
      feed: FeedService;
      companies: Company[];
      priceOf: PriceOf;
      writes: WriteQueue<Write>;
      requests: RequestMemory;
      ids?: Record<BotKind, string>;
      random?: () => number;
      now?: () => number;
      /** Called after a bot placed orders, so a screen that shows the bots can refresh. */
      changed?: () => void;
    },
  ) {
    this.ids = deps.ids ?? BOT_IDS;
    this.random = deps.random ?? Math.random;
    this.now = deps.now ?? Date.now;
    this.startedAt = this.now();
  }

  isBot(entityId: string): boolean {
    return entityId === this.ids.momentum || entityId === this.ids.contrarian;
  }

  get on(): boolean {
    return this.switchOn;
  }

  /**
   * At market open, or at boot with the market open. Bots already held (loaded at boot) are used
   * as they are. Otherwise sizes each bot from the teams held now and creates both rows, awaited
   * before they are held, so no bot order can be saved before its entity. Returns the notice only
   * when the rows were created now. Calls made together share one creation.
   */
  ensureCreated(): Promise<FeedItem | null> {
    this.creating ??= this.create().finally(() => {
      this.creating = undefined;
    });
    return this.creating;
  }

  private async create(): Promise<FeedItem | null> {
    if (this.held()) return null;
    const { entities, companies } = this.deps;
    const teams = entities.all().filter((entity) => !this.isBot(entity.id)).length;
    if (teams === 0) {
      console.log("No teams are registered, so no market bots were created.");
      return null;
    }
    const factor = teams / BOT_TEAMS_PER_START;
    const cash = roundMoney(factor * STARTING_CASH);
    const quantity = Math.round(factor * STARTER_SHARES);
    const rows = KINDS.map((kind) => ({
      id: this.ids[kind],
      name: BOT_NAMES[kind],
      cash,
      positions: companies.map((company) => ({ stockId: company.id, quantity, averageCost: company.openingPrice })),
    }));
    const created = await entityRepo.createFixed(rows);
    if (created) {
      for (const row of rows) entities.hydrate(toEntity(row));
    } else {
      // Saved before, though not held: load them as saved.
      for (const entity of await entityRepo.loadAll()) if (this.isBot(entity.id)) entities.hydrate(entity);
    }
    if (!this.held()) throw new Error("The market bots' rows could not be loaded.");
    return created ? this.deps.feed.announce(BOT_NOTICE) : null;
  }

  /** Both bots are held; their capital is fixed the first time this is true. */
  private held(): boolean {
    const all = new Map(this.deps.entities.all().map((entity) => [entity.id, entity]));
    if (!KINDS.every((kind) => all.has(this.ids[kind]))) return false;
    for (const kind of KINDS) this.capital[kind] ??= this.valueAtOpening(all.get(this.ids[kind])!);
    return true;
  }

  private valueAtOpening(entity: Entity): number {
    return roundMoney(
      this.deps.companies.reduce((sum, company) => sum + (entity.holdings[company.id] ?? 0) * company.openingPrice, entity.cash),
    );
  }

  /** A tick every `intervalMs` from now. Returns stop: call it before the write queue drains. */
  start(intervalMs = BOT_TICK_MS): () => void {
    clearInterval(this.timer);
    this.startedAt = this.now();
    this.stopped = false;
    this.timer = setInterval(() => this.tick(), intervalMs);
    return () => {
      this.stopped = true;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  /**
   * Each bot, in random order, decides at most one action, cancels its own resting orders in that
   * stock, and places the order or the two quotes. Only while on, not stopped, the bots held and some
   * stock tradable. A refused order is skipped; any other failure is logged; neither stops the tick.
   */
  tick(): void {
    // Capital is set once both bots are held (`ensureCreated`).
    if (this.stopped || !this.switchOn || this.capital.momentum === undefined) return;
    const { orders, companies } = this.deps;
    const tradable = new Map(companies.map((company) => [company.id, this.tradable(company.id)]));
    if (![...tradable.values()].some(Boolean)) return;
    const now = this.now();
    this.sample(now);
    const kinds = this.random() < 0.5 ? KINDS : [...KINDS].reverse();
    for (const kind of kinds) {
      try {
        // Read afresh for each bot: the other may have just traded.
        const id = this.ids[kind];
        const resting = orders.resting();
        const { cash, holdings } = availableTo(this.deps.entities.get(id), resting);
        const action = decide(
          {
            kind,
            now,
            freeCash: cash,
            freeHoldings: holdings,
            capital: this.capital[kind]!,
            stocks: companies.map((company) => this.view(company.id, !tradable.get(company.id))),
            ownOrders: resting.filter((order) => order.entityId === id),
            lastProbe: this.lastProbe,
          },
          this.random,
        );
        if (action) this.act(kind, action, resting);
      } catch (error) {
        this.stats[kind].failedTicks += 1;
        console.error(`The ${kind} bot's tick failed:`, error);
      }
    }
  }

  /**
   * The organizer's switch, `{ requestId, on }`: off cancels every bot resting order and the ticks
   * place nothing until it is on again. Saved as one bots_switch write. Throws FeedRejected. A
   * repeated request id returns the first answer and changes nothing.
   */
  setOn(payload: unknown): { done: string; fresh: boolean } {
    return this.deps.requests.once("bots", payload, (requestId) => {
      const { on } = payload as Record<string, unknown>;
      if (typeof on !== "boolean") throw new FeedRejected("Say whether the market bots are on or off.");
      this.switchOn = on;
      // Prices seen before a pause are no signal after it.
      this.samples.clear();
      if (!on) {
        for (const order of this.deps.orders.resting().filter((resting) => this.isBot(resting.entityId))) {
          this.deps.orders.cancel(order.stockId, order.id, order.entityId);
        }
      }
      const item = { id: randomUUID(), type: "bots_switch" as const, postedAt: this.now(), details: { on } };
      this.deps.writes.push({ feed: { item, credits: [], answer: { requestId } } });
      return { done: `The market bots are ${on ? "on" : "off"}.` };
    });
  }

  /** The bots as the organizer's view shows them; empty until both are held. */
  snapshot(): BotRow[] {
    if (this.capital.momentum === undefined) return [];
    const resting = this.deps.orders.resting();
    return KINDS.map((kind) => {
      const id = this.ids[kind];
      const { cash, holdings } = this.deps.entities.get(id);
      const stats = this.stats[kind];
      const held = Object.entries(holdings).reduce((sum, [stockId, quantity]) => sum + quantity * this.deps.priceOf(stockId), 0);
      return {
        kind,
        name: BOT_NAMES[kind],
        cash,
        netValue: roundMoney(cash + held),
        holdings,
        openOrders: resting.filter((order) => order.entityId === id).length,
        ordersPlaced: stats.placed,
        failedTicks: stats.failedTicks,
        lastActionAt: stats.lastAt,
        lastAction: stats.last,
      };
    });
  }

  /** At boot: the latest saved switch; with none saved, on. */
  /** A restart: prices and probes from the time undone are no signal. */
  reset(): void {
    this.samples.clear();
    this.lastProbe = {};
  }

  restore(on: boolean): void {
    this.switchOn = on;
  }

  private act(kind: BotKind, action: BotAction, resting: Order[]): void {
    const id = this.ids[kind];
    const { orders } = this.deps;
    for (const order of resting) {
      if (order.entityId === id && order.stockId === action.stockId) orders.cancel(order.stockId, order.id, id);
    }
    const sides: [OrderSide, number][] =
      action.kind === "quote" ? [["buy", action.bid], ["sell", action.ask]] : [[action.side, action.price]];
    for (const [side, price] of sides) {
      try {
        orders.place({
          id: randomUUID(),
          entityId: id,
          stockId: action.stockId,
          side,
          type: "limit",
          price,
          quantity: action.quantity,
          filledQuantity: 0,
          status: "open",
          createdAt: this.now(),
        });
        if (kind === "momentum") this.lastProbe[action.stockId] = side;
        const symbol = this.deps.companies.find((company) => company.id === action.stockId)?.symbol ?? "?";
        this.stats[kind] = {
          ...this.stats[kind],
          placed: this.stats[kind].placed + 1,
          lastAt: this.now(),
          last: `${side} ${action.quantity} ${symbol} at ₹${money(price)}`,
        };
        this.deps.changed?.();
      } catch (error) {
        // A halt or the market closing between the check and the order: the next tick decides again.
        if (!(error instanceof OrderRejected)) throw error;
      }
    }
  }

  private tradable(stockId: string): boolean {
    try {
      this.deps.orders.assertTradable(stockId);
      return true;
    } catch (error) {
      if (error instanceof OrderRejected) return false;
      throw error;
    }
  }

  /** Records each stock's price now, keeping one sample at or before the window's start. */
  private sample(now: number): void {
    for (const { id } of this.deps.companies) {
      const kept = [...(this.samples.get(id) ?? []), { at: now, price: this.deps.priceOf(id) }];
      const cutoff = now - BOT_SIGNAL_WINDOW_MS;
      const older = kept.filter((sample) => sample.at <= cutoff).length;
      this.samples.set(id, kept.slice(Math.max(0, older - 1)));
    }
  }

  private view(stockId: string, halted: boolean): StockView {
    const cutoff = this.now() - BOT_SIGNAL_WINDOW_MS;
    const ago = this.samples.get(stockId)?.find((sample) => sample.at <= cutoff);
    return {
      stockId,
      lastPrice: this.deps.priceOf(stockId),
      priceAgo: ago?.price ?? null,
      lastTradeAt: this.deps.orders.recentTrades(stockId).at(-1)?.executedAt ?? this.startedAt,
      halted,
    };
  }
}

function toEntity(row: { id: string; cash: number; positions: { stockId: string; quantity: number; averageCost: number }[] }): Entity {
  return {
    id: row.id,
    cash: row.cash,
    debt: 0,
    holdings: Object.fromEntries(row.positions.map((position) => [position.stockId, position.quantity])),
    averageCost: Object.fromEntries(row.positions.map((position) => [position.stockId, position.averageCost])),
  };
}

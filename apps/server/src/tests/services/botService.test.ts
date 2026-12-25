import { afterEach, describe, expect, it, vi } from "vitest";
import type { Company, FeedItem } from "@trade-rush/shared";
import { BOT_NAMES, BOT_TICK_MS } from "../../config/constants.js";
import * as entityRepo from "../../db/repositories/entityRepo.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import type { BotKind } from "../../domain/bots/strategy.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import { FeedRejected } from "../../domain/market/news.js";
import { BankService } from "../../services/bankService.js";
import { BOT_NOTICE, BotService } from "../../services/botService.js";
import { EntityService } from "../../services/entityService.js";
import type { FeedService } from "../../services/feedService.js";
import { OrderService, type SubmitOrderResult } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";

// Memory only: empty books, no trades, and bot rows "saved" by a stand-in.
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));
vi.mock("../../db/repositories/entityRepo.js", () => ({ createFixed: vi.fn(async () => true), loadAll: vi.fn(async () => []) }));

const T0 = 1_700_000_000_000;
const IDS: Record<BotKind, string> = { momentum: "TEST-bot-momentum", contrarian: "TEST-bot-contrarian" };
const BOT_IDS = Object.values(IDS);
const company = (id: string, symbol: string, openingPrice: number): Company => ({
  id, symbol, name: symbol, sector: "Test", risk: "low", profile: "Test", openingPrice,
});
const COMPANIES = [company("s1", "NEXO", 100), company("s2", "CRVN", 250)];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let sequence = 0;
const order = (entityId: string, stockId: string, side: Order["side"], price: number, quantity = 1): Order => ({
  id: `o${(sequence += 1)}`, entityId, stockId, side, type: "limit", price, quantity, filledQuantity: 0, status: "open", createdAt: Date.now(),
});

async function setup({ teams = 30, seed = 1 } = {}) {
  vi.useFakeTimers({ now: T0 });
  vi.mocked(entityRepo.createFixed).mockClear().mockResolvedValue(true);
  const pushed: Write[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry) => void pushed.push(entry));
  const entities = new EntityService();
  for (let i = 1; i <= teams; i++) {
    entities.hydrate({ id: `team-${i}`, cash: 80_000, debt: 0, holdings: { s1: 20, s2: 20 }, averageCost: { s1: 100, s2: 250 } });
  }
  const announced: FeedItem[] = [];
  const feed = {
    announce: vi.fn((headline: string) => {
      const item: FeedItem = { id: `item${announced.length + 1}`, type: "market", headline, postedAt: Date.now() };
      announced.push(item);
      return item;
    }),
  } as unknown as FeedService;
  const state = { open: true, halted: new Set<string>() };
  const priceOf = (stockId: string) =>
    orders.recentTrades(stockId).at(-1)?.price ?? COMPANIES.find((c) => c.id === stockId)!.openingPrice;
  // Teams may short (the switch is on); a bot never may.
  const orders: OrderService = new OrderService(entities, () => state.open, writes, {
    assertTradable: (stockId) => {
      if (state.halted.has(stockId)) throw new OrderRejected(`Trading in ${stockId} is halted.`);
    },
    shortPolicy: (entityId) => ({ enabled: !bots.isBot(entityId), priceOf }),
    risk: () => {
      throw new Error("unused");
    },
    buyRoom: () => null,
  });
  for (const { id } of COMPANIES) await orders.rehydrate(id);
  const bots: BotService = new BotService({
    orders, entities, feed, companies: COMPANIES, priceOf, writes, requests: new RequestMemory(), ids: IDS, random: mulberry32(seed),
  });
  const executed: SubmitOrderResult[] = [];
  orders.onExecuted((result) => executed.push(result));
  const byBots = () => executed.filter(({ order: placed }) => bots.isBot(placed.entityId));
  const botResting = () => orders.resting().filter((resting) => bots.isBot(resting.entityId));
  return { orders, entities, bots, writes, pushed, announced, state, executed, byBots, botResting };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BotService creation", () => {
  it("sizes each bot from 30 teams as 3 team starts, creates both rows, and posts the notice once", async () => {
    const { bots, entities, announced } = await setup({ teams: 30 });

    const notice = await bots.ensureCreated();

    expect(entityRepo.createFixed).toHaveBeenCalledTimes(1);
    expect(vi.mocked(entityRepo.createFixed).mock.calls[0]![0]).toEqual(
      (["momentum", "contrarian"] as const).map((kind) => ({
        id: IDS[kind],
        name: BOT_NAMES[kind],
        cash: 240_000,
        positions: [
          { stockId: "s1", quantity: 60, averageCost: 100 },
          { stockId: "s2", quantity: 60, averageCost: 250 },
        ],
      })),
    );
    expect(notice).toEqual(announced[0]);
    expect(notice?.headline).toBe(
      "Two market bots, Momentum and Contrarian, trade alongside teams. They follow fixed rules, have no inside information, and cannot borrow or sell short.",
    );
    expect(BOT_NOTICE).toBe(notice?.headline);
    expect(entities.get(IDS.momentum)).toEqual({
      id: IDS.momentum, cash: 240_000, debt: 0, holdings: { s1: 60, s2: 60 }, averageCost: { s1: 100, s2: 250 },
    });

    // A second call creates nothing and says nothing.
    expect(await bots.ensureCreated()).toBeNull();
    expect(entityRepo.createFixed).toHaveBeenCalledTimes(1);
    expect(announced).toHaveLength(1);
  });

  it("sizes each bot from 3 teams as 24,000 cash and 6 shares", async () => {
    const { bots, entities } = await setup({ teams: 3 });
    await bots.ensureCreated();
    expect(entities.get(IDS.contrarian)).toMatchObject({ cash: 24_000, holdings: { s1: 6, s2: 6 } });
  });

  it("creates nothing with no teams", async () => {
    const { bots, entities, announced } = await setup({ teams: 0 });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await bots.ensureCreated()).toBeNull();
    expect(entityRepo.createFixed).not.toHaveBeenCalled();
    expect(entities.all()).toEqual([]);
    expect(announced).toEqual([]);
    expect(log).toHaveBeenCalled();
  });

  it("calls made together share one creation and one notice", async () => {
    const { bots, announced } = await setup();
    const [first, second] = await Promise.all([bots.ensureCreated(), bots.ensureCreated()]);
    expect(entityRepo.createFixed).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(announced).toEqual([first]);
  });

  it("after a restart the bots loaded from the database are used: no second creation, no notice", async () => {
    const { bots, entities, announced, byBots } = await setup({ teams: 0 });
    // As loaded at boot, after trading: capital from these rows, not counted as teams.
    for (const id of BOT_IDS) {
      entities.hydrate({ id, cash: 10_000, debt: 0, holdings: { s1: 30, s2: 4 }, averageCost: { s1: 100, s2: 250 } });
    }
    expect(await bots.ensureCreated()).toBeNull();
    expect(entityRepo.createFixed).not.toHaveBeenCalled();
    expect(announced).toEqual([]);

    const stop = bots.start();
    vi.advanceTimersByTime(180_000);
    stop();
    expect(byBots().length).toBeGreaterThan(0);
  });

  it("rows already saved but not held are loaded, with no notice", async () => {
    const { bots, entities, announced } = await setup();
    vi.mocked(entityRepo.createFixed).mockResolvedValue(false);
    const saved = BOT_IDS.map((id) => ({ id, cash: 5, debt: 0, holdings: { s1: 1 }, averageCost: { s1: 100 } }));
    vi.mocked(entityRepo.loadAll).mockResolvedValue([...saved, { id: "someone", cash: 1, debt: 0, holdings: {}, averageCost: {} }]);
    expect(await bots.ensureCreated()).toBeNull();
    expect(entities.get(IDS.momentum)).toEqual(saved[0]);
    expect(entities.all().some((entity) => entity.id === "someone")).toBe(false);
    expect(announced).toEqual([]);
  });

  it("isBot is true only for the two bot ids", async () => {
    const { bots } = await setup();
    expect(BOT_IDS.map((id) => bots.isBot(id))).toEqual([true, true]);
    expect(bots.isBot("team-1")).toBe(false);
    expect(bots.isBot("market-bot-momentum")).toBe(false);
  });
});

describe("BotService ticks", () => {
  it("with no team trading, both bots have trades within 3 minutes of start", async () => {
    const { bots, executed } = await setup();
    await bots.ensureCreated();
    const stop = bots.start();
    vi.advanceTimersByTime(180_000);
    stop();

    const traders = new Set(executed.flatMap(({ trades }) => trades.flatMap((t) => [t.buyerEntityId, t.sellerEntityId])));
    expect(traders).toEqual(new Set(BOT_IDS));
  });

  it("quiet-market quotes do not pile up tick after tick", async () => {
    const { bots, botResting, executed } = await setup();
    await bots.ensureCreated();
    let most = 0;
    for (let i = 0; i < 400; i++) {
      vi.advanceTimersByTime(BOT_TICK_MS);
      bots.tick();
      const counts = new Map<string, number>();
      for (const resting of botResting()) {
        const key = `${resting.entityId}:${resting.stockId}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      most = Math.max(most, ...counts.values(), 0);
      // Never more than a bid and an ask per bot and company.
      expect(botResting().length).toBeLessThanOrEqual(BOT_IDS.length * COMPANIES.length * 2);
    }
    expect(most).toBe(2);
    expect(executed.length).toBeGreaterThan(0);
  });

  it("follows a 1% rise: Momentum buys and Contrarian sells that stock", async () => {
    const { bots, orders, byBots } = await setup();
    await bots.ensureCreated();
    const stop = bots.start();
    vi.advanceTimersByTime(BOT_TICK_MS);
    orders.place(order("team-1", "s1", "sell", 102));
    vi.advanceTimersByTime(55_000);
    orders.place(order("team-2", "s1", "buy", 102));
    vi.advanceTimersByTime(BOT_TICK_MS);
    stop();
    const sides = byBots().map(({ order: placed }) => `${placed.entityId}:${placed.stockId}:${placed.side}`);
    expect(sides).toContain(`${IDS.momentum}:s1:buy`);
    expect(sides).toContain(`${IDS.contrarian}:s1:sell`);
  });

  it("places no order in a halted stock, nor while the market is closed", async () => {
    const { bots, state, byBots } = await setup();
    await bots.ensureCreated();
    const place = vi.spyOn(OrderService.prototype, "place");
    state.halted.add("s1");
    const stop = bots.start();
    vi.advanceTimersByTime(300_000);
    expect(byBots().length).toBeGreaterThan(0);
    // Not even tried: the order path would refuse it, but the bot does not send it.
    expect(place.mock.calls.filter(([placed]) => placed.stockId === "s1")).toEqual([]);

    state.open = false;
    place.mockClear();
    vi.advanceTimersByTime(300_000);
    stop();
    expect(place).not.toHaveBeenCalled();
  });

  it("does nothing before the bots exist", async () => {
    const { bots, executed } = await setup();
    const stop = bots.start();
    vi.advanceTimersByTime(300_000);
    stop();
    expect(executed).toEqual([]);
  });

  it("a refused or failing order neither stops the tick nor the timer", async () => {
    const { bots, byBots } = await setup();
    await bots.ensureCreated();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const place = vi.spyOn(OrderService.prototype, "place");
    place.mockImplementationOnce(() => {
      throw new OrderRejected("Trading in s1 is halted.");
    });
    place.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const stop = bots.start();
    vi.advanceTimersByTime(300_000);
    stop();
    expect(place.mock.calls.length).toBeGreaterThan(2);
    expect(byBots().length).toBeGreaterThan(0);
    expect(error).toHaveBeenCalled();
  });

  it("bots never hold below 0 nor borrow across 1,000 ticks with random team orders, shorts included", async () => {
    const { bots, entities, orders } = await setup({ teams: 4, seed: 7 });
    await bots.ensureCreated();
    const random = mulberry32(99);
    for (let i = 0; i < 1_000; i++) {
      for (let j = 0; j < 3; j++) {
        const team = `team-${1 + Math.floor(random() * 4)}`;
        const stock = COMPANIES[Math.floor(random() * COMPANIES.length)]!;
        const mine = orders.openOrders(team);
        try {
          if (mine.length > 0 && random() < 0.3) {
            const victim = mine[Math.floor(random() * mine.length)]!;
            orders.cancel(victim.stockId, victim.id, team);
          } else {
            const last = orders.recentTrades(stock.id).at(-1)?.price ?? stock.openingPrice;
            const price = Math.round(last * (0.97 + random() * 0.06) * 100) / 100;
            orders.place(order(team, stock.id, random() < 0.5 ? "buy" : "sell", price, 1 + Math.floor(random() * 30)));
          }
        } catch (error) {
          if (!(error instanceof OrderRejected)) throw error;
        }
      }
      vi.advanceTimersByTime(BOT_TICK_MS);
      bots.tick();
      for (const id of BOT_IDS) {
        const bot = entities.get(id);
        expect(bot.debt).toBe(0);
        expect(bot.cash).toBeGreaterThanOrEqual(0);
        for (const { id: stockId } of COMPANIES) expect(bot.holdings[stockId] ?? 0).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("BotService switch", () => {
  it("off cancels every bot resting order, then ticks place nothing; one bots_switch write; a repeat acts once", async () => {
    const { bots, byBots, botResting, pushed } = await setup();
    await bots.ensureCreated();
    const stop = bots.start();
    // Quiet long enough for the Contrarian to quote.
    vi.advanceTimersByTime(120_000);
    expect(botResting().length).toBeGreaterThan(0);

    const payload = { requestId: "r1", on: false };
    expect(bots.setOn(payload)).toEqual({ done: "The market bots are off.", fresh: true });
    expect(bots.on).toBe(false);
    expect(botResting()).toEqual([]);
    const switches = () => pushed.flatMap((w) => ("feed" in w && w.feed.item.type === "bots_switch" ? [w.feed] : []));
    expect(switches()).toEqual([
      { item: { id: expect.any(String), type: "bots_switch", postedAt: Date.now(), details: { on: false } }, credits: [], answer: { requestId: "r1" } },
    ]);

    const before = byBots().length;
    vi.advanceTimersByTime(300_000);
    expect(byBots().length).toBe(before);

    // The same request again: answered, not acted on, even after the switch moved.
    expect(bots.setOn({ requestId: "r2", on: true }).fresh).toBe(true);
    expect(bots.setOn(payload)).toEqual({ done: "The market bots are off.", fresh: false });
    expect(bots.on).toBe(true);
    expect(switches()).toHaveLength(2);
    vi.advanceTimersByTime(300_000);
    stop();
    expect(byBots().length).toBeGreaterThan(before);
  });

  it("refuses a payload without on or off, or without a request id", async () => {
    const { bots, pushed } = await setup();
    expect(() => bots.setOn({ requestId: "r1", on: "yes" })).toThrow(FeedRejected);
    expect(() => bots.setOn({ on: true })).toThrow(FeedRejected);
    expect(pushed).toEqual([]);
  });

  it("restore sets the saved switch; on by default", async () => {
    const { bots } = await setup();
    expect(bots.on).toBe(true);
    bots.restore(false);
    expect(bots.on).toBe(false);
    bots.restore(true);
    expect(bots.on).toBe(true);
  });

  it("stop leaves no timer", async () => {
    const { bots } = await setup();
    await bots.ensureCreated();
    const before = vi.getTimerCount();
    const stop = bots.start();
    expect(vi.getTimerCount()).toBe(before + 1);
    stop();
    expect(vi.getTimerCount()).toBe(before);
    // A tick after stop does nothing.
    const place = vi.spyOn(OrderService.prototype, "place");
    vi.advanceTimersByTime(200_000);
    bots.tick();
    expect(place).not.toHaveBeenCalled();
  });
});

describe("BotService and the Bank", () => {
  it("a bot id cannot borrow and has shorts off, with margin trading on", async () => {
    const { bots, entities, orders, writes, pushed } = await setup();
    await bots.ensureCreated();
    const bank = new BankService({
      entities, writes, priceOf: () => 100, resting: () => orders.resting(), isBot: (id) => bots.isBot(id), requests: new RequestMemory(),
    });
    bank.setMarginOn(true);
    const before = pushed.length;
    expect(() => bank.borrow(IDS.momentum, { requestId: "r1", amount: 100 })).toThrow("A market bot cannot borrow.");
    expect(entities.get(IDS.momentum).debt).toBe(0);
    expect(pushed).toHaveLength(before);
    expect(BOT_IDS.map((id) => bank.shortPolicy(id).enabled)).toEqual([false, false]);
    expect(bank.shortPolicy("team-1").enabled).toBe(true);
  });
});

describe("BotService snapshot", () => {
  it("is empty before the bots exist", async () => {
    const { bots } = await setup();
    expect(bots.snapshot()).toEqual([]);
  });

  it("shows both bots with cash, net value and no activity before any tick", async () => {
    const { bots } = await setup();
    await bots.ensureCreated();
    const rows = bots.snapshot();

    expect(rows.map(({ kind, name }) => [kind, name])).toEqual([
      ["momentum", BOT_NAMES.momentum],
      ["contrarian", BOT_NAMES.contrarian],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ openOrders: 0, ordersPlaced: 0, failedTicks: 0, lastActionAt: null, lastAction: null });
      expect(row.netValue).toBeGreaterThan(row.cash);
    }
  });

  it("counts orders, remembers the last one, and tells the screen to refresh", async () => {
    const { bots } = await setup();
    const changed = vi.fn();
    (bots as unknown as { deps: { changed?: () => void } }).deps.changed = changed;
    await bots.ensureCreated();
    const stop = bots.start();
    vi.advanceTimersByTime(180_000);
    stop();

    const rows = bots.snapshot();
    expect(rows.every((row) => row.ordersPlaced > 0 && row.lastActionAt !== null)).toBe(true);
    expect(rows[0]!.lastAction).toMatch(/^(buy|sell) \d+ (NEXO|CRVN) at ₹\d+\.\d{2}$/);
    expect(changed).toHaveBeenCalled();
  });
});

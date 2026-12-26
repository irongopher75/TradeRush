import { afterEach, describe, expect, it, vi } from "vitest";
import { BREAK_MESSAGE, lockedMessage, type Company, type FeedItem } from "@trade-rush/shared";
import { BOT_TICK_MS } from "../../config/constants.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import { FeedRejected } from "../../domain/market/news.js";
import { BankService } from "../../services/bankService.js";
import { BotService } from "../../services/botService.js";
import { EntityService } from "../../services/entityService.js";
import type { FeedService } from "../../services/feedService.js";
import { GroupService } from "../../services/groupService.js";
import { HaltService } from "../../services/haltService.js";
import { MarginCallService } from "../../services/marginCallService.js";
import { NO_MARGIN_RISK, OrderService } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import type { RoundGates } from "../../services/roundService.js";
import { WriteQueue } from "../../services/writeQueue.js";

// A live OrderService with empty books and no database behind it.
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));
vi.mock("../../db/repositories/entityRepo.js", () => ({ createFixed: vi.fn(async () => true), loadAll: vi.fn(async () => []) }));

const COMPANY: Company = { id: "s1", symbol: "NEXO", name: "Nexora", sector: "Test", risk: "low", profile: "Test", openingPrice: 100 };
let sequence = 0;
const order = (entityId: string, side: Order["side"], price: number, quantity = 1): Order => ({
  id: `o${(sequence += 1)}`, entityId, stockId: "s1", side, type: "limit", price, quantity, filledQuantity: 0, status: "open", createdAt: 0,
});

function setup({ open = true, gates = undefined as RoundGates | undefined } = {}) {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  const state = { open };
  const pushed: Write[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry) => void pushed.push(entry));
  const entities = new EntityService();
  entities.hydrate({ id: "buyer", cash: 100_000, debt: 0, holdings: {}, averageCost: {} });
  entities.hydrate({ id: "seller", cash: 0, debt: 0, holdings: { s1: 100 }, averageCost: { s1: 100 } });
  // Over the maintenance ratio's line: 10 shares at 100 against 900 of debt.
  entities.hydrate({ id: "called", cash: 0, debt: 900, holdings: { s1: 10 }, averageCost: { s1: 100 } });
  const announced: FeedItem[] = [];
  const feed = {
    announce: vi.fn((headline: string) => {
      const item: FeedItem = { id: `item${announced.length + 1}`, type: "market", headline, postedAt: Date.now() };
      announced.push(item);
      return item;
    }),
  } as unknown as FeedService;
  const priceOf = (stockId: string) => orders.recentTrades(stockId).at(-1)?.price ?? 100;
  const orders: OrderService = new OrderService(entities, () => state.open, writes, {
    assertTradable: (stockId) => {
      groups.assertTradable();
      halts.assertTradable(stockId);
    },
    shortPolicy: () => ({ enabled: false, priceOf }),
    risk: () => NO_MARGIN_RISK,
    buyRoom: () => null,
  });
  const groups = new GroupService({
    feed, writes, requests: new RequestMemory(), isTradingOpen: () => state.open, entities, orders, priceOf, inCall: () => false, gates,
  });
  const halts = new HaltService({ companies: [COMPANY], priceOf, feed, writes, requests: new RequestMemory() });
  const bank = new BankService({ entities, writes, priceOf, resting: () => orders.resting(), isBot: () => false, requests: new RequestMemory() });
  const calls = new MarginCallService({ orders, entities, writes, priceOf });
  return { state, pushed, writes, entities, announced, orders, groups, halts, bank, calls, priceOf, feed };
}

const on = (id: string) => ({ requestId: id, on: true });
const off = (id: string) => ({ requestId: id, on: false });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("GroupService break", () => {
  it("starts and ends a break, saves each as a break ledger event, and announces it once in the feed", async () => {
    const { orders, groups, pushed, announced } = setup();
    await orders.rehydrate("s1");
    groups.assertTradable();

    expect(groups.setBreak(on("a"))).toMatchObject({ done: "The market is on a break.", fresh: true, item: announced[0] });
    expect(groups.onBreak).toBe(true);
    expect(() => groups.assertTradable()).toThrow(new OrderRejected(BREAK_MESSAGE));
    expect(pushed).toMatchObject([{ feed: { item: { type: "break", details: { on: true } }, answer: { requestId: "a" } } }]);
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({ type: "market" });

    expect(groups.setBreak(off("b"))).toMatchObject({ done: "The break has ended.", fresh: true });
    expect(groups.onBreak).toBe(false);
    expect(pushed.at(-1)).toMatchObject({ feed: { item: { type: "break", details: { on: false } } } });
    expect(announced).toHaveLength(2);
    groups.assertTradable();
  });

  it("speaks of merging in the break's announcement only while merging is open", () => {
    const open = setup();
    open.groups.setBreak(on("a"));
    expect(open.announced[0]!.headline).toBe("The market is on a break. New orders are refused until it ends; teams may merge.");

    const locked = setup({
      gates: {
        check: (feature) => {
          throw new OrderRejected(lockedMessage(feature, 3));
        },
      },
    });
    locked.groups.setBreak(on("a"));
    expect(locked.announced[0]!.headline).toBe("The market is on a break. New orders are refused until it ends.");
  });

  it("answers a repeated request id with the first answer, saving and announcing nothing more", () => {
    const { groups, pushed, announced } = setup();
    const first = groups.setBreak(on("a"));
    const again = groups.setBreak(on("a"));
    expect(again).toMatchObject({ done: first.done, fresh: false });
    expect(pushed).toHaveLength(1);
    expect(announced).toHaveLength(1);
  });

  it("refuses a break on a closed market, a second start, an end with no break, and a non-boolean", () => {
    const closed = setup({ open: false });
    expect(() => closed.groups.setBreak(on("a"))).toThrow(new FeedRejected("A break needs an open market."));
    vi.useRealTimers();
    const { groups, pushed } = setup();
    expect(() => groups.setBreak(off("b"))).toThrow(new FeedRejected("The market is not on a break."));
    groups.setBreak(on("c"));
    expect(() => groups.setBreak(on("d"))).toThrow(new FeedRejected("The market is already on a break."));
    expect(() => groups.setBreak({ requestId: "e", on: "yes" })).toThrow(FeedRejected);
    expect(() => groups.setBreak({ on: true })).toThrow(FeedRejected);
    expect(groups.onBreak).toBe(true);
    expect(pushed).toHaveLength(1);
  });

  it("restores the latest saved switch at boot, and no break when none is saved", () => {
    const { groups } = setup();
    groups.restoreBreak({ on: true, requestId: "a" });
    expect(groups.onBreak).toBe(true);
    groups.restoreBreak({ on: false });
    expect(groups.onBreak).toBe(false);
    groups.restoreBreak({ on: true });
    groups.restoreBreak(null);
    expect(groups.onBreak).toBe(false);
  });

  it("survives a restart: a new service restored from the saved row refuses orders, and from the end row does not", async () => {
    const { groups, pushed, feed, writes, orders, entities, priceOf } = setup();
    await orders.rehydrate("s1");
    groups.setBreak(on("a"));
    const saved = (index: number) => {
      const { item, answer } = (pushed[index] as { feed: { item: { details: Record<string, unknown> }; answer: object } }).feed;
      return { ...item.details, ...answer };
    };
    const restart = (latest: Record<string, unknown> | null) => {
      const restored = new GroupService({
        feed, writes, requests: new RequestMemory(), isTradingOpen: () => true, entities, orders, priceOf, inCall: () => false,
      });
      restored.restoreBreak(latest);
      return restored;
    };

    expect(() => restart(saved(0)).assertTradable()).toThrow(new OrderRejected(BREAK_MESSAGE));
    groups.setBreak(off("b"));
    expect(() => restart(saved(1)).assertTradable()).not.toThrow();
    // A repeated start after a restart does not double up: the break row is already the latest.
    expect(restart(saved(0)).setBreak(off("c")).done).toBe("The break has ended.");
  });

  it("refuses every new order from a team during a break, and accepts them again after", async () => {
    const { orders, groups } = setup();
    await orders.rehydrate("s1");
    groups.setBreak(on("a"));
    expect(() => orders.place(order("buyer", "buy", 100))).toThrow(new OrderRejected(BREAK_MESSAGE));
    expect(() => orders.place(order("seller", "sell", 100))).toThrow(new OrderRejected(BREAK_MESSAGE));
    expect(orders.resting()).toEqual([]);

    groups.setBreak(off("b"));
    expect(orders.place(order("buyer", "buy", 100)).order.status).toBe("open");
  });

  it("lets cancels, loans, repayments, interest and dividends work during a break", async () => {
    const { orders, groups, bank, entities } = setup();
    await orders.rehydrate("s1");
    const resting = orders.place(order("buyer", "buy", 90)).order;
    bank.setMargin({ requestId: "m", on: true });
    groups.setBreak(on("a"));

    await orders.cancelOrder("s1", resting.id, "buyer");
    expect(orders.resting()).toEqual([]);
    expect(bank.borrow("buyer", { requestId: "l1", amount: 1000 })).toMatchObject({ amount: 1000, fresh: true });
    expect(bank.repay("buyer", { requestId: "r1", amount: 400 })).toMatchObject({ fresh: true });
    expect(entities.get("buyer").debt).toBe(600);
    expect(bank.interest({ requestId: "i1" }).charges).toHaveLength(2);
    expect(entities.get("buyer").debt).toBeGreaterThan(600);
  });

  it("makes a margin call that cannot sell during a break wait, then sell once it ends", async () => {
    const { orders, groups, calls, entities, pushed } = setup();
    await orders.rehydrate("s1");
    orders.place(order("buyer", "buy", 100, 20));
    groups.setBreak(on("a"));
    const saved = pushed.length;

    expect(() => calls.check()).not.toThrow();
    expect(entities.get("called")).toMatchObject({ cash: 0, debt: 900, holdings: { s1: 10 } });
    expect(orders.resting()).toHaveLength(1);
    expect(calls.inCall("called")).toBe(true);
    // Only notices, no trades or fills, were written; a second check is as harmless.
    calls.check();
    expect(entities.get("called")).toMatchObject({ cash: 0, debt: 900, holdings: { s1: 10 } });
    expect(pushed.slice(saved).every((write) => "feed" in write)).toBe(true);

    groups.setBreak(off("b"));
    calls.check();
    expect(entities.get("called").holdings.s1).toBeLessThan(10);
    expect(entities.get("called").debt).toBeLessThan(900);
  });

  it("makes the bots place nothing during a break and trade again after it", async () => {
    const { orders, groups, entities, writes, feed, priceOf } = setup();
    await orders.rehydrate("s1");
    const bots = new BotService({
      orders, entities, feed, companies: [COMPANY], priceOf, writes, requests: new RequestMemory(),
      ids: { momentum: "momentum", contrarian: "contrarian" },
    });
    await bots.ensureCreated();
    groups.setBreak(on("a"));
    const error = vi.spyOn(console, "error");

    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(BOT_TICK_MS);
      bots.tick();
    }
    expect(orders.resting().filter(({ entityId }) => bots.isBot(entityId))).toEqual([]);
    expect(error).not.toHaveBeenCalled();

    groups.setBreak(off("b"));
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(BOT_TICK_MS);
      bots.tick();
    }
    expect(orders.resting().some(({ entityId }) => bots.isBot(entityId))).toBe(true);
  });

  it("leaves a manual halt in force after the break ends", async () => {
    const { orders, groups, halts } = setup();
    await orders.rehydrate("s1");
    halts.halt({ requestId: "h", action: "halt", stockId: "s1" });
    groups.setBreak(on("a"));
    expect(() => orders.place(order("buyer", "buy", 100))).toThrow(new OrderRejected(BREAK_MESSAGE));

    groups.setBreak(off("b"));
    expect(() => orders.place(order("buyer", "buy", 100))).toThrow(/halted by the organizers/);
    halts.halt({ requestId: "r", action: "resume", stockId: "s1" });
    expect(orders.place(order("buyer", "buy", 100)).order.status).toBe("open");
    halts.stop();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Company, FeedItem, HaltUpdate } from "@trade-rush/shared";
import { HALT_MS } from "../../config/constants.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order, Trade } from "../../domain/engine/types.js";
import { FeedRejected } from "../../domain/market/news.js";
import { EntityService } from "../../services/entityService.js";
import type { FeedService } from "../../services/feedService.js";
import { HaltService } from "../../services/haltService.js";
import { OPEN_RULES, OrderService } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";

// A live OrderService with empty books and no database behind it.
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

const T0 = 1_700_000_000_000;
const company = (id: string, symbol: string, name: string): Company => ({
  id, symbol, name, sector: "Test", risk: "low", profile: "Test", openingPrice: 100,
});
const COMPANIES = [company("s1", "NEXO", "Nexora"), company("s2", "CRVN", "Corvane")];
const HALTED_BY_ORGANIZERS = "Trading in Nexora is halted by the organizers until they resume it.";

let sequence = 0;
const order = (entityId: string, side: Order["side"], price: number, quantity = 1, stockId = "s1"): Order => ({
  id: `o${(sequence += 1)}`, entityId, stockId, side, type: "limit", price, quantity, filledQuantity: 0, status: "open", createdAt: 0,
});

async function setup(recentTrades?: (stockId: string) => Trade[]) {
  vi.useFakeTimers({ now: T0 });
  const pushed: Write[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry) => void pushed.push(entry));
  const entities = new EntityService();
  entities.hydrate({ id: "buyer", cash: 100_000, debt: 0, holdings: {}, averageCost: {} });
  entities.hydrate({ id: "seller", cash: 0, debt: 0, holdings: { s1: 100, s2: 100 }, averageCost: {} });
  const announced: FeedItem[] = [];
  const feed = {
    announce: vi.fn((headline: string, stockId?: string) => {
      const item: FeedItem = { id: `item${announced.length + 1}`, type: "market", headline, ...(stockId ? { stockId } : {}), postedAt: Date.now() };
      announced.push(item);
      return item;
    }),
  } as unknown as FeedService;
  const orders: OrderService = new OrderService(entities, () => true, writes, {
    ...OPEN_RULES,
    assertTradable: (stockId) => halts.assertTradable(stockId),
  });
  for (const { id } of COMPANIES) await orders.rehydrate(id);
  const halts: HaltService = new HaltService({
    companies: COMPANIES,
    priceOf: (stockId) => orders.recentTrades(stockId).at(-1)?.price ?? 100,
    recentTrades,
    feed,
    writes,
    requests: new RequestMemory(),
  });
  orders.onExecuted((result) => halts.recordTrades(result));
  const changes: { updates: HaltUpdate[]; item: FeedItem }[] = [];
  halts.onChange((updates, item) => changes.push({ updates, item }));
  /** The seller sells the buyer one share at `price`. */
  const tradeAt = (price: number, stockId = "s1") => {
    orders.place(order("seller", "sell", price, 1, stockId));
    return orders.place(order("buyer", "buy", price, 1, stockId));
  };
  const ledger = () => pushed.flatMap((w) => ("feed" in w ? [w.feed.item] : []));
  return { orders, halts, announced, changes, tradeAt, ledger, pushed };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("HaltService breaker", () => {
  it("halts a stock after a flash rally, once the breaching order is complete, for HALT_MS", async () => {
    const { orders, halts, announced, changes, tradeAt, ledger } = await setup();
    const resting = orders.place(order("seller", "sell", 130)).order;
    for (const price of [100, 104, 108]) {
      tradeAt(price);
      vi.advanceTimersByTime(10_000);
    }
    expect(halts.snapshot().halts).toEqual([]);

    // The breaching trade itself completes.
    expect(tradeAt(111).trades).toHaveLength(1);

    const halt = { stockId: "s1", until: Date.now() + HALT_MS, reason: "breaker" };
    expect(halts.snapshot()).toEqual({ halts: [halt], serverNow: Date.now() });
    expect(announced.map((item) => item.headline)).toEqual(["Trading in Nexora (NEXO) is halted for 60 seconds after a 10% move."]);
    expect(changes).toEqual([{ updates: [{ stockId: "s1", halt, serverNow: Date.now() }], item: announced[0] }]);
    expect(ledger().at(-1)).toEqual({
      id: expect.any(String), type: "halt", postedAt: Date.now(), details: { stockId: "s1", reason: "breaker", until: halt.until },
    });
    expect(() => orders.place(order("buyer", "buy", 111))).toThrow(
      new OrderRejected("Trading in Nexora is halted. It resumes in 60 seconds."),
    );
    vi.advanceTimersByTime(15_000);
    expect(() => halts.assertTradable("s1")).toThrow(new OrderRejected("Trading in Nexora is halted. It resumes in 45 seconds."));
    vi.advanceTimersByTime(44_500);
    expect(() => halts.assertTradable("s1")).toThrow(new OrderRejected("Trading in Nexora is halted. It resumes in 1 second."));
    // The other company trades on, and a cancel is always allowed.
    halts.assertTradable("s2");
    await orders.cancelOrder("s1", resting.id, "seller");

    vi.advanceTimersByTime(500);

    expect(halts.snapshot().halts).toEqual([]);
    expect(announced.at(-1)!.headline).toBe("Trading in Nexora (NEXO) has resumed.");
    expect(changes.at(-1)).toEqual({ updates: [{ stockId: "s1", halt: null, serverNow: Date.now() }], item: announced.at(-1) });
    expect(ledger().at(-1)).toMatchObject({ type: "resume", details: { stockId: "s1", reason: "breaker", until: null } });
    // Reset to the last price, 111: 115 is under 10% from it, though far over from 100.
    expect(tradeAt(115).trades).toHaveLength(1);
    expect(halts.snapshot().halts).toEqual([]);
  });

  it("starts each window at boot from the last price before the last 2 minutes, plus the trades in them", async () => {
    const trades = (stockId: string): Trade[] =>
      stockId === "s1"
        ? [
          { id: "t1", stockId, buyOrderId: "b", sellOrderId: "s", price: 100, quantity: 1, executedAt: T0 - 180_000 },
          { id: "t2", stockId, buyOrderId: "b", sellOrderId: "s", price: 105, quantity: 1, executedAt: T0 - 60_000 },
        ]
        : [];
    const { halts, tradeAt } = await setup(trades);

    tradeAt(115); // 9.5% from 105
    expect(halts.snapshot().halts).toEqual([]);
    tradeAt(116); // 10.5% from 105
    expect(halts.snapshot().halts).toHaveLength(1);
    // s2 has no trade: its opening price is the reference.
    tradeAt(110, "s2");
    expect(halts.snapshot().halts.map((halt) => halt.stockId)).toEqual(["s1", "s2"]);
  });

  it("never shortens or replaces a manual halt with an automatic one", async () => {
    const { halts, changes } = await setup();
    halts.halt({ requestId: "r1", action: "halt", stockId: "s1" });
    const before = halts.snapshot();

    halts.recordTrades({
      order: order("buyer", "buy", 150),
      trades: [{ trade: { id: "t", stockId: "s1", buyOrderId: "a", sellOrderId: "b", price: 150, quantity: 1, executedAt: T0 }, buyerEntityId: "buyer", sellerEntityId: "seller" }],
    });

    expect(halts.snapshot()).toEqual(before);
    expect(changes).toHaveLength(1);
  });

  it("leaves no timer after stop", async () => {
    const { halts, tradeAt } = await setup();
    tradeAt(100);
    tradeAt(120);
    halts.halt({ requestId: "r1", action: "halt", stockId: "s2", minutes: 5 });
    expect(vi.getTimerCount()).toBe(2);

    halts.stop();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("HaltService organizer halts", () => {
  it("halts one company for some minutes, then resumes it on time", async () => {
    const { halts, announced, ledger } = await setup();

    expect(halts.halt({ requestId: "r1", action: "halt", stockId: "s1", minutes: 5 })).toEqual({
      done: "Halted NEXO (Nexora) for 5 minutes.", fresh: true,
    });

    expect(halts.snapshot().halts).toEqual([{ stockId: "s1", until: T0 + 300_000, reason: "manual" }]);
    expect(announced.at(-1)).toMatchObject({ headline: "Trading in Nexora (NEXO) is halted by the organizers for 5 minutes.", stockId: "s1" });
    expect(ledger().at(-1)).toMatchObject({ type: "halt", details: { stockId: "s1", reason: "manual", until: T0 + 300_000, requestId: "r1" } });
    expect(() => halts.assertTradable("s1")).toThrow(new OrderRejected("Trading in Nexora is halted. It resumes in 300 seconds."));
    vi.advanceTimersByTime(300_000);
    expect(halts.snapshot().halts).toEqual([]);
    expect(announced.at(-1)!.headline).toBe("Trading in Nexora (NEXO) has resumed.");
  });

  it("halts with no minutes until an organizer resumes, which ends it at once", async () => {
    const { halts, announced, ledger } = await setup();
    halts.halt({ requestId: "r1", action: "halt", stockId: "s1" });
    vi.advanceTimersByTime(24 * 3_600_000);

    expect(() => halts.assertTradable("s1")).toThrow(new OrderRejected(HALTED_BY_ORGANIZERS));
    expect(announced.at(-1)!.headline).toBe("Trading in Nexora (NEXO) is halted by the organizers.");

    expect(halts.halt({ requestId: "r2", action: "resume", stockId: "s1" })).toEqual({ done: "Resumed NEXO (Nexora).", fresh: true });
    halts.assertTradable("s1");
    expect(announced.at(-1)!.headline).toBe("Trading in Nexora (NEXO) has resumed.");
    expect(ledger().at(-1)).toMatchObject({ type: "resume", details: { stockId: "s1", reason: "manual", until: null, requestId: "r2" } });
  });

  it("replaces an automatic halt with a manual one, and resume ends either", async () => {
    const { halts, tradeAt } = await setup();
    tradeAt(100);
    tradeAt(120);
    expect(halts.snapshot().halts[0]!.reason).toBe("breaker");

    halts.halt({ requestId: "r1", action: "halt", stockId: "s1" });
    vi.advanceTimersByTime(HALT_MS * 2);
    expect(() => halts.assertTradable("s1")).toThrow(new OrderRejected(HALTED_BY_ORGANIZERS));

    halts.halt({ requestId: "r2", action: "resume", stockId: "s1" });
    halts.assertTradable("s1");
  });

  it("halts and resumes every company with one feed item each way", async () => {
    const { halts, announced, changes } = await setup();

    expect(halts.halt({ requestId: "r1", action: "halt" })).toEqual({ done: "Halted all companies until resumed.", fresh: true });
    for (const { id } of COMPANIES) expect(() => halts.assertTradable(id)).toThrow(OrderRejected);
    expect(announced.map((item) => [item.headline, item.stockId])).toEqual([["Trading in all companies is halted by the organizers.", undefined]]);
    expect(changes.at(-1)!.updates.map((update) => update.stockId)).toEqual(["s1", "s2"]);

    expect(halts.halt({ requestId: "r2", action: "resume" })).toEqual({ done: "Resumed all companies.", fresh: true });
    for (const { id } of COMPANIES) halts.assertTradable(id);
    expect(announced.at(-1)!.headline).toBe("Trading in all companies has resumed.");
    expect(changes.at(-1)!.updates).toEqual([
      { stockId: "s1", halt: null, serverNow: T0 },
      { stockId: "s2", halt: null, serverNow: T0 },
    ]);
  });

  it("halts every company for some minutes", async () => {
    const { halts, announced } = await setup();
    expect(halts.halt({ requestId: "r1", action: "halt", minutes: 1 })).toEqual({ done: "Halted all companies for 1 minute.", fresh: true });
    expect(announced.at(-1)!.headline).toBe("Trading in all companies is halted by the organizers for 1 minute.");
    vi.advanceTimersByTime(60_000);
    expect(halts.snapshot().halts).toEqual([]);
    // One resume item per company as each one's time runs out.
    expect(announced.slice(1).map((item) => item.headline)).toEqual([
      "Trading in Nexora (NEXO) has resumed.",
      "Trading in Corvane (CRVN) has resumed.",
    ]);
  });

  it.each([
    ["0 minutes", { action: "halt", stockId: "s1", minutes: 0 }],
    ["181 minutes", { action: "halt", stockId: "s1", minutes: 181 }],
    ["1.5 minutes", { action: "halt", stockId: "s1", minutes: 1.5 }],
    ["minutes as text", { action: "halt", stockId: "s1", minutes: "5" }],
    ["an unknown company", { action: "halt", stockId: "nope" }],
    ["an unknown action", { action: "pause", stockId: "s1" }],
    ["no request id", { action: "halt", stockId: "s1", requestId: undefined }],
    ["resuming a company that is not halted", { action: "resume", stockId: "s1" }],
    ["resuming all when none is halted", { action: "resume" }],
  ])("refuses %s, changing nothing", async (_case, payload) => {
    const { halts, announced, pushed } = await setup();
    expect(() => halts.halt({ requestId: "r1", ...payload })).toThrow(FeedRejected);
    expect(halts.snapshot().halts).toEqual([]);
    expect(announced).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it("acts once for a repeated request id, answering with the first answer", async () => {
    const { halts, announced, pushed } = await setup();
    const first = halts.halt({ requestId: "r1", action: "halt", stockId: "s1", minutes: 5 });
    vi.advanceTimersByTime(60_000);

    expect(halts.halt({ requestId: "r1", action: "halt", stockId: "s1", minutes: 5 })).toEqual({ ...first, fresh: false });
    expect(halts.snapshot().halts[0]!.until).toBe(T0 + 300_000);
    expect(announced).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });

  it("has no halt in a new service, as after a restart", async () => {
    const { halts } = await setup();
    halts.halt({ requestId: "r1", action: "halt" });
    const { halts: restarted } = await setup();
    expect(restarted.snapshot().halts).toEqual([]);
  });
});

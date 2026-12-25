import { afterEach, describe, expect, it, vi } from "vitest";
import type { Company } from "@trade-rush/shared";
import { CALL_TARGET_RATIO, HALT_MS, MAX_CALL_ROUNDS, SHORT_LIMIT } from "../../config/constants.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { isCalled, marginRatio } from "../../domain/bank/margin.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import { availableTo, type Entity } from "../../domain/entities/entity.js";
import { FeedRejected } from "../../domain/market/news.js";
import { BankService } from "../../services/bankService.js";
import { EntityService } from "../../services/entityService.js";
import { FeedService } from "../../services/feedService.js";
import { HaltService } from "../../services/haltService.js";
import { MarginCallService } from "../../services/marginCallService.js";
import { OrderService, type OrderRules } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";

// Live services, wired as index.ts wires them, with empty books and no database: every write is recorded, none saved.
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

const T0 = 1_700_000_000_000;
const OPENING: Record<string, number> = { s1: 100, s2: 40, s3: 250 };
const STOCKS = Object.keys(OPENING);
const BOT = "bot";

/** Whole paise, so every sum below is exact integer arithmetic. */
const paise = (amount: number): number => Math.round(amount * 100);

/** Deterministic, so a failing seed can be replayed. */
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

const company = (id: string): Company => ({
  id, symbol: id.toUpperCase(), name: `Company ${id}`, sector: "Test", risk: "low", profile: "Test", openingPrice: OPENING[id]!,
});

type Seed = { id: string; cash: number; debt?: number; holdings?: Record<string, number> };

/**
 * A market over `seeds`, wired as the server wires it: halts refuse orders, a trade schedules a margin
 * check on the next turn, the breaker hears every executed order. Time is fake. Every write is checked
 * as it is pushed against a shadow ledger kept only from writes, so memory that changes without a
 * write (or a write that does not add up) is caught.
 */
async function market(seeds: Seed[]) {
  vi.useFakeTimers({ now: T0 });
  const pushed: Write[] = [];
  const problems: string[] = [];
  const shadow = new Map<string, Entity>();
  const writes = new WriteQueue<Write>(async () => undefined);
  vi.spyOn(writes, "push").mockImplementation((entry) => {
    pushed.push(entry);
    audit(entry);
  });
  const entities = new EntityService();
  const flags = { open: true, inCheck: false };
  const ref: { bank?: BankService; halts?: HaltService; calls?: MarginCallService } = {};
  const rules: OrderRules = {
    assertTradable: (stockId) => ref.halts!.assertTradable(stockId),
    shortPolicy: (id) => ref.bank!.shortPolicy(id),
    risk: (entity, resting) => ref.bank!.risk(entity, resting),
    buyRoom: () => null,
  };
  const orders = new OrderService(entities, () => flags.open, writes, rules);
  for (const stockId of STOCKS) await orders.rehydrate(stockId);
  const lastPrice = (stockId: string) => orders.recentTrades(stockId).at(-1)?.price;
  const priceOf = (stockId: string) => lastPrice(stockId) ?? OPENING[stockId]!;
  const calls = new MarginCallService({ orders, entities, writes, priceOf });
  const bank = new BankService({
    entities, writes, priceOf, resting: () => orders.resting(), isBot: (id) => id === BOT,
    inCall: (id) => calls.inCall(id), requests: new RequestMemory(),
  });
  const feed = new FeedService({
    writes, entities, companies: STOCKS.map(company), lastPrice, isTradingOpen: () => flags.open,
    resting: () => orders.resting(),
  });
  const halts = new HaltService({
    companies: STOCKS.map(company), priceOf, recentTrades: (s) => orders.recentTrades(s), feed, writes,
    requests: new RequestMemory(),
  });
  Object.assign(ref, { bank, halts, calls });

  // Audit first: no order is ever accepted in a halted stock, whoever sent it.
  const executed: { order: Order; traded: number; forced: boolean }[] = [];
  orders.onExecuted(({ order, trades }) => {
    if (halts.snapshot().halts.some((h) => h.stockId === order.stockId)) {
      problems.push(`order ${order.id} (${order.entityId}) accepted in halted ${order.stockId}`);
    }
    executed.push({ order, traded: trades.length, forced: flags.inCheck });
  });
  orders.onExecuted(({ trades }) => {
    if (trades.length > 0) calls.schedule();
  });
  orders.onExecuted((result) => halts.recordTrades(result));

  // Checked at placement: an accepted short sale was allowed and within the limit at that moment;
  // a forced sale never opens a short, a forced buy only covers one.
  const place = orders.place.bind(orders);
  vi.spyOn(orders, "place").mockImplementation((order) => {
    const held = entities.get(order.entityId).holdings[order.stockId] ?? 0;
    const freeHoldings = availableTo(entities.get(order.entityId), orders.resting()).holdings;
    const free = freeHoldings[order.stockId] ?? 0;
    const shortOn = ref.bank!.shortPolicy(order.entityId).enabled;
    const after = { ...freeHoldings, [order.stockId]: free - order.quantity };
    const shortValue = Object.entries(after).reduce((sum, [s, q]) => (q < 0 ? sum + paise(-q * priceOf(s)) : sum), 0);
    const result = place(order);
    if (order.side === "sell" && free - order.quantity < 0) {
      if (!shortOn) problems.push(`short sale ${order.id} by ${order.entityId} accepted with shorts off`);
      if (shortValue > paise(SHORT_LIMIT)) problems.push(`short sale ${order.id} over the limit`);
    }
    if (!flags.inCheck) return result;
    const filled = result.trades.reduce((sum, { trade }) => sum + trade.quantity, 0);
    if (order.type !== "market") problems.push(`forced order ${order.id} is not a market order`);
    if (order.side === "sell" && free - order.quantity < 0) problems.push(`forced sale ${order.id} could open a short`);
    if (order.side === "buy" && (held >= 0 || held + filled > 0)) problems.push(`forced buy ${order.id} is not a cover`);
    return result;
  });
  const check = calls.check.bind(calls);
  vi.spyOn(calls, "check").mockImplementation(() => {
    const outer = flags.inCheck;
    flags.inCheck = true;
    try {
      return check();
    } finally {
      flags.inCheck = outer;
    }
  });

  for (const { id, cash, debt = 0, holdings = {} } of seeds) {
    const entity: Entity = {
      id, cash, debt, holdings,
      averageCost: Object.fromEntries(Object.keys(holdings).map((s) => [s, OPENING[s]!])),
    };
    entities.hydrate(entity);
    shadow.set(id, structuredClone(entity));
  }

  /** Replays a write onto the shadow ledger, checking that each change adds up. */
  function audit(entry: Write): void {
    // This test makes no merge, split or restart.
    if ("cancelled" in entry || "group" in entry || "restart" in entry) return;
    if ("placed" in entry) {
      const { order, fills, entities: after } = entry.placed;
      const moved = new Map<string, { cash: number; shares: number }>();
      const at = (id: string) => moved.get(id) ?? (moved.set(id, { cash: 0, shares: 0 }), moved.get(id)!);
      for (const { trade, buyerEntityId, sellerEntityId } of fills) {
        if (buyerEntityId === sellerEntityId) problems.push(`order ${order.id} traded with itself`);
        at(buyerEntityId).cash -= paise(trade.price * trade.quantity);
        at(buyerEntityId).shares += trade.quantity;
        at(sellerEntityId).cash += paise(trade.price * trade.quantity);
        at(sellerEntityId).shares -= trade.quantity;
      }
      for (const e of after) {
        const was = shadow.get(e.id)!;
        const m = moved.get(e.id) ?? { cash: 0, shares: 0 };
        if (paise(e.cash) - paise(was.cash) !== m.cash) problems.push(`order ${order.id}: ${e.id} cash moved wrong`);
        if (e.debt !== was.debt) problems.push(`order ${order.id}: ${e.id} debt moved by a trade`);
        for (const s of STOCKS) {
          const change = s === order.stockId ? m.shares : 0;
          if ((e.holdings[s] ?? 0) - (was.holdings[s] ?? 0) !== change) problems.push(`order ${order.id}: ${e.id} ${s} moved wrong`);
        }
        shadow.set(e.id, structuredClone(e));
      }
      return;
    }
    const { item, credits } = entry.feed;
    const details = "details" in item ? (item.details as Record<string, unknown>) : {};
    for (const e of credits) {
      const was = shadow.get(e.id)!;
      if (item.type === "repay" || item.type === "loan") {
        const sign = item.type === "loan" ? 1 : -1;
        const amount = paise(details.amount as number) * sign;
        if (paise(e.cash) - paise(was.cash) !== amount || paise(e.debt) - paise(was.debt) !== amount) {
          problems.push(`${item.type} ${item.id}: ${e.id} cash/debt moved wrong`);
        }
      } else if (item.type === "interest") {
        if (e.cash !== was.cash || e.debt < was.debt) problems.push(`interest ${item.id}: ${e.id} moved wrong`);
      } else if (item.type !== "dividend") {
        problems.push(`${item.type} ${item.id} credits ${e.id}`);
      }
      if (JSON.stringify(e.holdings) !== JSON.stringify(was.holdings)) problems.push(`${item.type} ${item.id} moved shares of ${e.id}`);
      shadow.set(e.id, structuredClone(e));
    }
    if (flags.inCheck && !["repay", "margin_call", "halt", "market"].includes(item.type)) {
      problems.push(`a margin check wrote ${item.type}`);
    }
    if (flags.inCheck && item.type === "repay" && typeof details.call !== "string") problems.push("a call's repayment names no call");
  }

  const shares = Object.fromEntries(STOCKS.map((s) => [s, entities.all().reduce((sum, e) => sum + (e.holdings[s] ?? 0), 0)]));

  /** Memory equals the ledger the writes describe, and the invariants hold. */
  function verify(expectedNet: number, where: string): void {
    expect(problems, where).toEqual([]);
    for (const e of entities.all()) expect(e, `${where}: ${e.id} changed without a write`).toEqual(shadow.get(e.id));
    expect(netPaise(entities), `${where}: sum(cash) - sum(debt)`).toBe(expectedNet);
    for (const s of STOCKS) {
      expect(entities.all().reduce((sum, e) => sum + (e.holdings[s] ?? 0), 0), `${where}: shares of ${s}`).toBe(shares[s]);
    }
    const resting = orders.resting();
    for (const e of entities.all()) {
      expect(e.cash, `${where}: ${e.id} cash`).toBeGreaterThanOrEqual(0);
      expect(e.debt, `${where}: ${e.id} debt`).toBeGreaterThanOrEqual(0);
      expect(paise(e.cash) / 100, `${where}: ${e.id} cash in paise`).toBe(e.cash);
      expect(paise(e.debt) / 100, `${where}: ${e.id} debt in paise`).toBe(e.debt);
      const free = availableTo(e, resting);
      expect(free.cash, `${where}: ${e.id} free cash`).toBeGreaterThanOrEqual(0);
      if (e.id === BOT) {
        expect(e.debt, `${where}: bot debt`).toBe(0);
        for (const s of STOCKS) expect(free.holdings[s] ?? 0, `${where}: bot holding ${s}`).toBeGreaterThanOrEqual(0);
      }
    }
  }

  const order = (id: string, entityId: string, side: Order["side"], quantity: number, price?: number, stockId = "s1"): Order => ({
    id, entityId, stockId, side, type: price === undefined ? "market" : "limit", price, quantity, filledQuantity: 0,
    status: "open", createdAt: Date.now(),
  });

  return { entities, orders, bank, feed, halts, calls, pushed, flags, priceOf, executed, verify, order, problems };
}

type Market = Awaited<ReturnType<typeof market>>;

const netPaise = (entities: EntityService): number => entities.all().reduce((sum, e) => sum + paise(e.cash) - paise(e.debt), 0);

function expectRefusal(error: unknown): void {
  // Anything else (a plain Error from settlement, a TypeError) means a check was missed upstream.
  if (!(error instanceof OrderRejected || error instanceof FeedRejected)) throw error;
}

/**
 * Runs checks until one writes nothing; at most `limit`. A margin call that keeps acting on an
 * unchanged market would never settle.
 */
function settle(m: Market, limit = 10): number {
  for (let n = 1; n <= limit; n += 1) {
    const before = m.pushed.length;
    m.calls.check();
    if (m.pushed.length === before) return n;
  }
  return Infinity;
}

const TEAMS = ["t0", "t1", "t2", "t3", "t4"];
const ALL = [...TEAMS, BOT];

/** One seeded run of `steps` random actions with calls and halts live, asserting after every one. */
async function run(seed: number, steps: number) {
  const rand = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  // Some teams start poor, so a large loan soon calls them.
  const m = await market(ALL.map((id) => ({
    id, cash: id !== BOT && rand() < 0.4 ? int(0, 3000) : 80_000, holdings: Object.fromEntries(STOCKS.map((s) => [s, 20])),
  })));
  m.bank.setMarginOn(true);
  let expectedNet = netPaise(m.entities);
  const counts: Record<string, number> = {};
  const count = (key: string, by = 1) => (counts[key] = (counts[key] ?? 0) + by);
  let n = 0;

  for (let step = 0; step < steps; step += 1) {
    const where = `seed ${seed} step ${step}`;
    const roll = rand();
    let kind = "";
    const forcedBefore = m.executed.filter((e) => e.forced && e.traded > 0).length;
    try {
      if (roll < 0.45) {
        kind = "order";
        const entityId = pick(ALL);
        const stockId = pick(STOCKS);
        const side = rand() < 0.5 ? "buy" : "sell";
        const type = rand() < 0.25 ? "market" : "limit";
        const quantity = rand() < 0.1 ? int(100, 800) : int(1, 40);
        // Wide enough that some orders sweep past the breaker.
        const price = type === "limit" ? Math.max(0.01, Math.round(m.priceOf(stockId) * (0.88 + rand() * 0.24) * 100) / 100) : undefined;
        n += 1;
        m.orders.place(m.order(`o-${seed}-${n}`, entityId, side, quantity, price, stockId));
        // Most of the time the scheduled check runs on the next turn, as in the server.
        if (rand() < 0.7) vi.advanceTimersByTime(0);
      } else if (roll < 0.52) {
        kind = "cancel";
        const resting = m.orders.resting();
        if (resting.length === 0) continue;
        const target = pick(resting);
        m.orders.cancel(target.stockId, target.id, target.entityId);
      } else if (roll < 0.62) {
        kind = "loan";
        m.bank.borrow(pick(TEAMS), { requestId: `l-${seed}-${step}`, amount: pick([int(1, 100_000), int(1000, 30_000)]) });
      } else if (roll < 0.65) {
        kind = "repay";
        m.bank.repay(pick(TEAMS), { requestId: `r-${seed}-${step}`, amount: int(1, 20_000) });
      } else if (roll < 0.68) {
        kind = "switch";
        m.bank.setMarginOn(!m.bank.marginOn);
      } else if (roll < 0.78) {
        kind = "check";
        m.calls.check();
      } else if (roll < 0.82) {
        kind = "halt";
        const stockId = rand() < 0.2 ? undefined : pick(STOCKS);
        const action = rand() < 0.5 ? "halt" : "resume";
        const minutes = rand() < 0.3 ? undefined : int(1, 3);
        m.halts.halt({ requestId: `h-${seed}-${step}`, action, ...(stockId ? { stockId } : {}), ...(minutes ? { minutes } : {}) });
      } else if (roll < 0.94) {
        kind = "tick";
        vi.advanceTimersByTime(30_000);
      } else if (roll < 0.97) {
        kind = "interest";
        const { preview } = m.bank.interest({ requestId: `i-${seed}-${step}` });
        expectedNet -= paise(preview.total);
      } else {
        kind = "dividend";
        const stockId = pick(STOCKS);
        const { preview } = m.feed.dividend({ requestId: `d-${seed}-${step}`, stockId, perShare: int(1, 300) / 100 });
        expectedNet += paise(preview.total) - paise(preview.charged);
      }
      count(kind);
    } catch (error) {
      expectRefusal(error);
    }
    m.verify(expectedNet, `${where} (${kind})`);

    if (kind === "check" || kind === "tick") {
      // Whatever the market, the calls settle: a further check with nothing changed does nothing.
      const checks = settle(m);
      expect(checks, `${where}: margin checks never settle`).toBeLessThan(Infinity);
      m.verify(expectedNet, `${where} (settle)`);
    }
    count("forcedTrades", m.executed.filter((e) => e.forced && e.traded > 0).length - forcedBefore);
  }
  const ledger = m.pushed.flatMap((w) => ("feed" in w && "details" in w.feed.item ? [w.feed.item] : []));
  count("notices", ledger.filter((item) => item.type === "margin_call").length);
  count("breakerHalts", ledger.filter((item) => item.type === "halt" && item.details.reason === "breaker").length);
  count("callRepayments", ledger.filter((item) => item.type === "repay" && "call" in item.details).length);
  m.halts.stop();
  return counts;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("conservation with margin calls and halts live", () => {
  const SEEDS = Array.from({ length: 20 }, (_, i) => 4242 + i * 104_729);
  const totals: Record<string, number> = {};

  it.each(SEEDS)("seed %i: 500 actions keep money and shares conserved, calls settle, halts hold", async (seed) => {
    const counts = await run(seed, 500);
    // Halts refuse many orders; the run must still have traded.
    expect(counts.order ?? 0).toBeGreaterThan(40);
    for (const [kind, value] of Object.entries(counts)) totals[kind] = (totals[kind] ?? 0) + value;
  });

  it("across the seeds, calls sold and repaid, breakers tripped and organizers halted", () => {
    for (const kind of ["forcedTrades", "notices", "callRepayments", "breakerHalts", "halt", "loan", "interest", "dividend"]) {
      expect(totals[kind] ?? 0, kind).toBeGreaterThan(0);
    }
  });
});

describe("margin calls, adversarial cases", () => {
  /** x and y only make prices and liquidity. */
  const traders = (team: Omit<Seed, "id">, more: Seed[] = []): Seed[] => [
    { id: "team", ...team },
    { id: "x", cash: 1_000_000 },
    { id: "y", cash: 0, holdings: { s1: 1000, s2: 1000, s3: 1000 } },
    ...more,
  ];
  let k = 0;
  const id = () => `a${(k += 1)}`;
  /** y sells x one share, so `price` is the last price; a breaker it trips is lifted by the organizers. */
  const tradeAt = (m: Market, price: number, stockId = "s1") => {
    m.orders.place(m.order(id(), "y", "sell", 1, price, stockId));
    m.orders.place(m.order(id(), "x", "buy", 1, price, stockId));
    if (m.halts.snapshot().halts.some((h) => h.stockId === stockId)) m.halts.halt({ requestId: id(), action: "resume", stockId });
  };

  it("finds only the team's own bid: sells nothing and keeps the bid; another's bid then takes a part", async () => {
    // 100 x 80 + 1,000 = 9,000 against 6,500: 1.38.
    const m = await market(traders({ cash: 1000, debt: 6500, holdings: { s1: 100 } }));
    // The team's bid rests below the trade at 80, holding 948 of its cash.
    const own = m.orders.place(m.order("own", "team", "buy", 12, 79)).order;
    tradeAt(m, 80);
    const net = netPaise(m.entities);

    const [first] = m.calls.check();

    // Only the free 52 is repaid; the stock has no bid but the team's own.
    expect(first).toMatchObject({ repaid: 52, sold: [], covered: [], finished: false });
    expect(m.entities.get("team")).toMatchObject({ cash: 948, debt: 6448 });
    expect(m.orders.openOrders("team")).toEqual([own]);
    expect(m.entities.get("team").holdings.s1).toBe(100);
    expect(m.calls.inCall("team")).toBe(true);
    expect(settle(m)).toBe(1);
    m.verify(net, "own bid only");

    // A thin bid from someone else: the team's own bid is cancelled (freeing its 948), 10 shares sold
    // into the bid, and everything free repaid.
    m.orders.place(m.order(id(), "x", "buy", 10, 78));
    const [second] = m.calls.check();
    expect(second).toMatchObject({ repaid: 1728, sold: [{ stockId: "s1", quantity: 10, amount: 780 }], finished: false });
    expect(m.orders.openOrders("team")).toEqual([]);
    expect(m.entities.get("team")).toMatchObject({ cash: 0, debt: 4720, holdings: { s1: 90 } });
    expect(m.calls.inCall("team")).toBe(true);
    expect(settle(m)).toBe(1);
    m.verify(net, "partial");
  });

  it("with every book empty, tells each called team once and changes nothing", async () => {
    const m = await market(traders({ cash: 0, debt: 5000, holdings: { s1: 30 } }, [
      { id: "u", cash: 0, debt: 9000, holdings: { s2: 100, s3: 10 } },
    ]));
    const net = netPaise(m.entities);
    const entitiesBefore = structuredClone(m.entities.all());

    const notices = m.calls.check();

    expect(notices).toHaveLength(2);
    for (const notice of notices) expect(notice).toMatchObject({ repaid: 0, sold: [], covered: [], finished: false });
    expect(m.entities.all()).toEqual(entitiesBefore);
    expect(m.executed).toEqual([]);
    expect(m.calls.check()).toEqual([]);
    vi.advanceTimersByTime(60_000);
    expect(m.calls.check()).toEqual([]);
    m.verify(net, "empty books");
  });

  it("under a halt of every company, repays from free cash only and leaves orders alone; sells once resumed", async () => {
    const m = await market(traders({ cash: 500, debt: 6000, holdings: { s1: 50, s2: 50 } }));
    // 500 + 50 x 80 + 50 x 40 = 6,500 against 6,000.
    tradeAt(m, 80);
    m.orders.place(m.order(id(), "x", "buy", 200, 80));
    m.orders.place(m.order(id(), "x", "buy", 200, 40, "s2"));
    const own = m.orders.place(m.order("own", "team", "sell", 5, 200, "s2")).order;
    const net = netPaise(m.entities);
    m.halts.halt({ requestId: "h1", action: "halt" });
    // The trade's scheduled check runs now, under the halt: only the free 500 is repaid.
    vi.advanceTimersByTime(0);
    expect(m.calls.recent("team")).toMatchObject([{ repaid: 500, sold: [], finished: false }]);
    expect(m.entities.get("team")).toMatchObject({ cash: 0, debt: 5500 });

    expect(m.calls.check()).toEqual([]);
    expect(m.orders.openOrders("team")).toEqual([own]);
    expect(m.entities.get("team").holdings).toEqual({ s1: 50, s2: 50 });
    expect(m.calls.inCall("team")).toBe(true);
    m.verify(net, "halted");

    m.halts.halt({ requestId: "h2", action: "resume" });
    const [done] = m.calls.check();
    // All 50 of s1 at 80, then 21 of s2 at 40, its own offer there cancelled first.
    expect(done).toMatchObject({
      repaid: 4833.34,
      sold: [{ stockId: "s1", quantity: 50, amount: 4000 }, { stockId: "s2", quantity: 21, amount: 840 }],
      finished: true,
    });
    expect(m.orders.openOrders("team")).toEqual([]);
    expect(marginRatio(m.entities.get("team"), m.priceOf)!).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
    m.verify(net, "resumed");
  });

  it("a forced sale that trips the breaker completes; the rest of the call waits in that stock and moves to the next", async () => {
    // At opening prices: 100 x 100 + 50 x 40 = 12,000 against 8,500: 1.41, called.
    const m = await market([
      { id: "team", cash: 0, debt: 8500, holdings: { s1: 100, s2: 50 } },
      { id: "x", cash: 1_000_000 },
    ]);
    {
      m.orders.place(m.order("b1", "x", "buy", 5, 100));
      m.orders.place(m.order("b2", "x", "buy", 100, 85));
      m.orders.place(m.order("b3", "x", "buy", 100, 40, "s2"));
      const net = netPaise(m.entities);

      const [notice] = m.calls.check();

      // Need 3,833.34 at 100: 39 shares, 5 at 100 and 34 at 85 (15% down). The order completes, then s1 halts.
      const s1Trades = m.orders.recentTrades("s1");
      expect(s1Trades.map((t) => [t.price, t.quantity])).toEqual([[100, 5], [85, 34]]);
      expect(m.halts.snapshot().halts).toMatchObject([{ stockId: "s1", reason: "breaker" }]);
      // Still short of the target at 85, and s1 now refuses orders, so the call moves to s2: all 50 at 40.
      expect(notice).toMatchObject({
        repaid: 5390,
        sold: [{ stockId: "s1", quantity: 39, amount: 3390 }, { stockId: "s2", quantity: 50, amount: 2000 }],
        finished: false,
      });
      expect(m.entities.get("team")).toMatchObject({ cash: 0, debt: 3110, holdings: { s1: 61, s2: 0 } });
      expect(m.calls.inCall("team")).toBe(true);
      expect(settle(m)).toBe(1);
      m.verify(net, "breaker mid-call");

      // The halt ends; the next check finishes the call at 85: (1.75 x 3,110 - 5,185) / 0.75 = 343.34, 5 shares.
      vi.advanceTimersByTime(HALT_MS);
      expect(m.halts.snapshot().halts).toEqual([]);
      const [done] = m.calls.check();
      expect(done).toMatchObject({ repaid: 343.34, sold: [{ stockId: "s1", quantity: 5, amount: 425 }], finished: true });
      expect(m.entities.get("team")).toMatchObject({ cash: 81.66, debt: 2766.66, holdings: { s1: 56 } });
      expect(m.calls.inCall("team")).toBe(false);
      m.verify(net, "after the halt");
    }
  });

  it("a team whose assets are below its liabilities sells everything, repays what it can, and keeps the rest of its debt", async () => {
    const m = await market(traders({ cash: 0, debt: 5000, holdings: { s1: 10 } }));
    m.orders.place(m.order(id(), "x", "buy", 50, 100));
    const net = netPaise(m.entities);

    const [notice] = m.calls.check();

    expect(notice).toMatchObject({ repaid: 1000, sold: [{ stockId: "s1", quantity: 10, amount: 1000 }], finished: false, ratioAfter: 0 });
    expect(m.entities.get("team")).toMatchObject({ cash: 0, debt: 4000, holdings: { s1: 0 } });
    expect(m.calls.inCall("team")).toBe(true);
    expect(m.calls.check()).toEqual([]);
    m.verify(net, "insolvent");
  });

  it("covers a short through ordinary buys while the margin switch is off", async () => {
    const m = await market(traders({ cash: 3000, holdings: {} }));
    m.bank.setMarginOn(true);
    m.orders.place(m.order(id(), "x", "buy", 40, 100));
    m.orders.place(m.order("short", "team", "sell", 40));
    vi.advanceTimersByTime(0);
    m.bank.setMarginOn(false);
    // 7,000 cash against 40 x 130 = 5,200: 1.35.
    tradeAt(m, 130);
    m.orders.place(m.order(id(), "y", "sell", 100, 130));
    const net = netPaise(m.entities);
    expect(isCalled(m.entities.get("team"), m.priceOf)).toBe(true);

    const [notice] = m.calls.check();

    // (1.75 x 5,200 - 7,000) / 0.75 = 2,800.00: 21 shares at 130 = 2,730, then one more to pass 1.75.
    expect(notice).toMatchObject({ covered: [{ stockId: "s1", quantity: 22, amount: 2860 }], finished: true });
    expect(m.entities.get("team")).toMatchObject({ cash: 4140, holdings: { s1: -18 } });
    expect(m.bank.marginOn).toBe(false);
    m.verify(net, "covered with the switch off");
  });

  it("a chain of calls, each team's sale calling the next, stops at MAX_CALL_ROUNDS and is finished by the next check", async () => {
    // Team i (6 shares, no cash) is called below D_i / 4: thresholds 0.2 apart, one-share bids 0.1 apart,
    // and each called team sells 2 shares, taking the price just under the next threshold. Listed last
    // first, so each is reached only in the round after the sale that calls it.
    const chain = Array.from({ length: 8 }, (_, i): Seed => ({
      id: `c${i}`, cash: 0, debt: Math.round(4 * (99.95 - 0.2 * i) * 100) / 100, holdings: { s1: 6 },
    }));
    const m = await market([{ id: "x", cash: 1_000_000 }, { id: "y", cash: 0, holdings: { s1: 10 } }, ...[...chain].reverse()]);
    for (let level = 0; level < 60; level += 1) m.orders.place(m.order(`bid${level}`, "x", "buy", 1, Math.round((99.9 - 0.1 * level) * 100) / 100));
    const net = netPaise(m.entities);
    const round = vi.spyOn(m.calls as unknown as { round: () => boolean }, "round");

    // y's sale at 99.9 calls c0 only.
    m.orders.place(m.order("start", "y", "sell", 1));
    expect(chain.filter((c) => isCalled(m.entities.get(c.id), m.priceOf)).map((c) => c.id)).toEqual(["c0"]);
    const first = m.calls.check();

    expect(MAX_CALL_ROUNDS).toBe(5);
    expect(round).toHaveBeenCalledTimes(MAX_CALL_ROUNDS);
    const handled = first.length;
    expect(handled).toBeLessThan(chain.length);
    const waiting = chain.filter((c) => isCalled(m.entities.get(c.id), m.priceOf));
    expect(waiting.length).toBeGreaterThan(0);
    m.verify(net, "after the capped check");

    // Later checks pick up where the cap stopped, and the chain settles.
    expect(settle(m, 10)).toBeLessThan(Infinity);
    for (const c of chain) expect(isCalled(m.entities.get(c.id), m.priceOf), c.id).toBe(false);
    expect(m.halts.snapshot().halts).toEqual([]);
    m.verify(net, "chain settled");
  });

  it("a scheduled check after a trade runs once on the next turn, and a forced order that trades nothing schedules none", async () => {
    const m = await market(traders({ cash: 0, debt: 5000, holdings: { s1: 30 } }));
    const check = vi.mocked(m.calls.check);
    tradeAt(m, 100);
    tradeAt(m, 100);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(check).toHaveBeenCalledTimes(1);
    // Called, nothing to sell into: its notice, then no further check scheduled by itself.
    vi.advanceTimersByTime(10 * HALT_MS);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

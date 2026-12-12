import { describe, expect, it, vi } from "vitest";
import type { Company } from "@trade-rush/shared";
import { INTEREST_RATE, LOAN_LIMIT, SHORT_LIMIT } from "../../config/constants.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import { availableTo, type Entity } from "../../domain/entities/entity.js";
import { FeedRejected } from "../../domain/market/news.js";
import { BankService } from "../../services/bankService.js";
import { EntityService } from "../../services/entityService.js";
import { FeedService } from "../../services/feedService.js";
import { OrderService, type OrderRules } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { WriteQueue } from "../../services/writeQueue.js";

// Live services with empty books and no database behind them: every write is recorded, none saved.
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

const OPENING: Record<string, number> = { s1: 100, s2: 40, s3: 250 };
const STOCKS = Object.keys(OPENING);
const STARTER_SHARES = 20;
const BOT = "bot";
const TEAMS = ["t0", "t1", "t2", "t3", "t4"];
const ALL = [...TEAMS, BOT];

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

/** Every entity starts with STARTER_SHARES of each stock and the cash given. */
async function market(cashOf: (id: string) => number) {
  const pushed: Write[] = [];
  const writes = new WriteQueue<Write>(async () => undefined);
  vi.spyOn(writes, "push").mockImplementation((entry) => void pushed.push(entry));
  const entities = new EntityService();
  const flags = { open: true };
  const ref: { bank?: BankService } = {};
  const rules: OrderRules = {
    assertTradable: () => undefined,
    shortPolicy: (id) => ref.bank!.shortPolicy(id),
    risk: (entity, resting) => ref.bank!.risk(entity, resting),
    buyRoom: () => null,
  };
  const orders = new OrderService(entities, () => flags.open, writes, rules);
  for (const stockId of STOCKS) await orders.rehydrate(stockId);
  const lastPrice = (stockId: string) => orders.recentTrades(stockId).at(-1)?.price;
  const priceOf = (stockId: string) => lastPrice(stockId) ?? OPENING[stockId]!;
  const bank = new BankService({
    entities, writes, priceOf, resting: () => orders.resting(), isBot: (id) => id === BOT, requests: new RequestMemory(),
  });
  ref.bank = bank;
  const feed = new FeedService({
    writes, entities, companies: STOCKS.map(company), lastPrice, isTradingOpen: () => flags.open,
    resting: () => orders.resting(),
  });
  for (const id of ALL) {
    entities.hydrate({
      id,
      cash: cashOf(id),
      debt: 0,
      holdings: Object.fromEntries(STOCKS.map((s) => [s, STARTER_SHARES])),
      averageCost: { ...OPENING },
    });
  }
  return { entities, orders, bank, feed, pushed, flags, priceOf };
}

type Market = Awaited<ReturnType<typeof market>>;

/** Everything a refused action must leave as it was. */
function stateOf(m: Market) {
  return structuredClone({
    entities: m.entities.all().sort((a, b) => a.id.localeCompare(b.id)),
    resting: m.orders.resting(),
    trades: STOCKS.map((s) => m.orders.recentTrades(s).length),
    writes: m.pushed.length,
    feed: m.feed.recent().length,
    marginOn: m.bank.marginOn,
  });
}

const netPaise = (m: Market): number =>
  m.entities.all().reduce((sum, e) => sum + paise(e.cash) - paise(e.debt), 0);
const sharesOf = (m: Market, stockId: string): number =>
  m.entities.all().reduce((sum, e) => sum + (e.holdings[stockId] ?? 0), 0);
const byId = (m: Market): Map<string, Entity> => new Map(m.entities.all().map((e) => [e.id, structuredClone(e)]));

/** Value of short positions at the given prices, in paise, independent of the product's own helper. */
function shortPaise(holdings: Record<string, number>, prices: Record<string, number>): number {
  return Object.entries(holdings).reduce((sum, [s, q]) => (q < 0 ? sum + paise(-q * prices[s]!) : sum), 0);
}

function expectRefusal(error: unknown): void {
  // Anything else (a plain Error from settlement, a TypeError) means a check was missed upstream.
  if (!(error instanceof OrderRejected || error instanceof FeedRejected)) throw error;
}

/** The invariants that hold after every step, whatever the step was. */
function checkInvariants(m: Market, expectedNet: number, where: string): void {
  expect(netPaise(m), `${where}: sum(cash) - sum(debt)`).toBe(expectedNet);
  for (const s of STOCKS) expect(sharesOf(m, s), `${where}: shares of ${s}`).toBe(ALL.length * STARTER_SHARES);
  const resting = m.orders.resting();
  for (const e of m.entities.all()) {
    expect(e.cash, `${where}: ${e.id} cash`).toBeGreaterThanOrEqual(0);
    expect(e.debt, `${where}: ${e.id} debt`).toBeGreaterThanOrEqual(0);
    expect(paise(e.cash) / 100, `${where}: ${e.id} cash in whole paise`).toBe(e.cash);
    expect(paise(e.debt) / 100, `${where}: ${e.id} debt in whole paise`).toBe(e.debt);
    const free = availableTo(e, resting);
    // A resting buy can always settle: its reserved cash is never spent elsewhere.
    expect(free.cash, `${where}: ${e.id} free cash`).toBeGreaterThanOrEqual(0);
    for (const q of Object.values(e.holdings)) expect(Number.isInteger(q)).toBe(true);
    if (e.id === BOT) {
      expect(e.debt, `${where}: bot debt`).toBe(0);
      for (const s of STOCKS) {
        expect(e.holdings[s] ?? 0, `${where}: bot holding ${s}`).toBeGreaterThanOrEqual(0);
        expect(free.holdings[s] ?? 0, `${where}: bot free holding ${s}`).toBeGreaterThanOrEqual(0);
      }
    }
  }
}

/** The entities a write carries must equal memory at the moment it is pushed. */
function checkLastWrite(m: Market, where: string): void {
  const write = m.pushed.at(-1)!;
  const carried = "feed" in write ? write.feed.credits : "placed" in write ? write.placed.entities : [];
  for (const e of carried) expect(e, `${where}: write of ${e.id}`).toEqual(m.entities.get(e.id));
}

/** One seeded run of `steps` random actions, asserting after every one. */
async function run(seed: number, steps: number): Promise<{ accepted: Record<string, number> }> {
  const rand = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)]!;
  // Some teams start poor, so dividend charges reach debt and buys are refused.
  const m = await market((id) => (id !== BOT && rand() < 0.3 ? int(0, 3000) : 80_000));
  let expectedNet = netPaise(m);
  const sent: Record<string, Record<string, unknown>[]> = { loan: [], repay: [], interest: [], dividend: [] };
  const accepted: Record<string, number> = {};
  let n = 0;

  for (let step = 0; step < steps; step += 1) {
    const where = `seed ${seed} step ${step}`;
    const before = stateOf(m);
    const pre = byId(m);
    const preResting = m.orders.resting();
    const prices = Object.fromEntries(STOCKS.map((s) => [s, m.priceOf(s)]));
    const roll = rand();
    let kind = "unknown";
    let outcome: "accepted" | "refused" | "repeat" = "accepted";
    let delta = 0;

    try {
      if (roll < 0.5) {
        kind = "order";
        const entityId = pick(ALL);
        const stockId = pick(STOCKS);
        const side = rand() < 0.5 ? "buy" : "sell";
        const type = rand() < 0.25 ? "market" : "limit";
        const quantity = rand() < 0.1 ? int(100, 1500) : int(1, 40);
        const base = prices[stockId]!;
        const price = type === "limit" ? Math.max(0.01, Math.round(base * (0.9 + rand() * 0.2) * 100) / 100) : undefined;
        n += 1;
        const order: Order = {
          id: `o-${seed}-${n}`, entityId, stockId, side, type, price, quantity, filledQuantity: 0, status: "open",
          createdAt: Date.now(),
        };
        const free = availableTo(pre.get(entityId)!, preResting);
        const policy = m.bank.shortPolicy(entityId);
        const { trades } = m.orders.place(order);
        // Accepted: the order-time limits held.
        if (entityId === BOT) expect(policy.enabled).toBe(false);
        if (side === "buy") {
          const spent = trades.reduce((sum, t) => sum + paise(t.trade.price * t.trade.quantity), 0);
          if (type === "limit") expect(paise(price! * quantity), where).toBeLessThanOrEqual(paise(free.cash));
          else expect(spent, where).toBeLessThanOrEqual(paise(free.cash));
        } else {
          const after = (free.holdings[stockId] ?? 0) - quantity;
          if (!policy.enabled) expect(after, `${where}: sell within free holding`).toBeGreaterThanOrEqual(0);
          else if (after < 0) {
            expect(shortPaise({ ...free.holdings, [stockId]: after }, prices), `${where}: short limit`)
              .toBeLessThanOrEqual(paise(SHORT_LIMIT));
          }
        }
        // Each fill moves exactly price x quantity and quantity shares between its two sides.
        const moved = new Map(ALL.map((id) => [id, { cash: 0, shares: 0 }]));
        for (const { trade, buyerEntityId, sellerEntityId } of trades) {
          expect(buyerEntityId).not.toBe(sellerEntityId);
          if (type === "limit") {
            if (side === "buy") expect(trade.price).toBeLessThanOrEqual(price!);
            else expect(trade.price).toBeGreaterThanOrEqual(price!);
          }
          const cost = paise(trade.price * trade.quantity);
          moved.get(buyerEntityId)!.cash -= cost;
          moved.get(buyerEntityId)!.shares += trade.quantity;
          moved.get(sellerEntityId)!.cash += cost;
          moved.get(sellerEntityId)!.shares -= trade.quantity;
        }
        for (const id of ALL) {
          const was = pre.get(id)!;
          const now = m.entities.get(id);
          expect(paise(now.cash) - paise(was.cash), `${where}: ${id} cash moved`).toBe(moved.get(id)!.cash);
          expect(now.debt, `${where}: ${id} debt untouched by a trade`).toBe(was.debt);
          for (const s of STOCKS) {
            const change = s === stockId ? moved.get(id)!.shares : 0;
            expect((now.holdings[s] ?? 0) - (was.holdings[s] ?? 0), `${where}: ${id} ${s}`).toBe(change);
          }
        }
      } else if (roll < 0.6) {
        kind = "cancel";
        const resting = m.orders.resting();
        const target = resting.length > 0 && rand() < 0.85 ? pick(resting) : undefined;
        const stockId = target?.stockId ?? pick(STOCKS);
        // Sometimes the wrong team, or an order that is not resting.
        const entityId = target && rand() < 0.85 ? target.entityId : pick(ALL);
        m.orders.cancelOrder(stockId, target?.id ?? `missing-${step}`, entityId).catch(() => undefined);
        // cancelOrder is async but does its work synchronously; read the outcome from the book.
        const gone = target !== undefined && !m.orders.resting().some((o) => o.id === target.id);
        if (!gone) outcome = "refused";
        else expect(m.entities.all().sort((a, b) => a.id.localeCompare(b.id))).toEqual(before.entities);
      } else if (roll < 0.65) {
        kind = "switch";
        m.bank.setMarginOn(!m.bank.marginOn);
      } else if (roll < 0.66 || (!m.flags.open && roll < 0.76)) {
        // Closed only briefly, so most of the run trades.
        kind = "trading";
        m.flags.open = !m.flags.open;
      } else if (roll < 0.84) {
        kind = roll < 0.76 ? "loan" : "repay";
        const entityId = pick(ALL);
        const resend = sent[kind]!.filter((p) => p.entityId === entityId);
        const amount = pick<unknown>([int(1, 70_000), int(1, 5000), int(1, 200_000) / 100, 0, -5, 1.234, "100"]);
        const payload = resend.length > 0 && rand() < 0.15
          ? pick(resend)
          : { requestId: `${kind}-${seed}-${step}`, amount, entityId };
        const was = pre.get(entityId)!;
        const freeCash = availableTo(was, preResting).cash;
        const { amount: done, fresh } = kind === "loan"
          ? m.bank.borrow(entityId, payload)
          : m.bank.repay(entityId, payload);
        if (!fresh) outcome = "repeat";
        else {
          sent[kind]!.push(payload);
          const now = m.entities.get(entityId);
          if (kind === "loan") {
            expect(entityId).not.toBe(BOT);
            expect(done).toBe(payload.amount);
            expect(paise(was.debt) + paise(done), `${where}: loan limit`).toBeLessThanOrEqual(paise(LOAN_LIMIT));
            expect(paise(now.cash) - paise(was.cash)).toBe(paise(done));
          } else {
            expect(paise(done)).toBe(Math.min(paise(payload.amount as number), paise(was.debt), paise(freeCash)));
            expect(paise(now.cash) - paise(was.cash)).toBe(-paise(done));
          }
          expect(paise(now.debt) - paise(was.debt)).toBe(paise(now.cash) - paise(was.cash));
        }
      } else if (roll < 0.88) {
        kind = "interest";
        const mode = rand();
        const payload = mode < 0.15 && sent.interest!.length > 0
          ? pick(sent.interest!)
          : mode < 0.3 ? { requestId: `i-${seed}-${step}`, preview: true }
          : mode < 0.35 ? {} : { requestId: `i-${seed}-${step}` };
        const result = m.bank.interest(payload);
        if (!result.fresh) outcome = "repeat";
        else {
          sent.interest!.push(payload);
          let total = 0;
          for (const was of pre.values()) {
            const charge = was.debt > 0 ? paise(was.debt * INTEREST_RATE) : 0;
            total += charge;
            const now = m.entities.get(was.id);
            expect(now.cash, `${where}: interest leaves cash`).toBe(was.cash);
            expect(paise(now.debt) - paise(was.debt), `${where}: ${was.id} interest`).toBe(charge);
          }
          expect(paise(result.preview.total)).toBe(total);
          delta = -total;
        }
      } else {
        kind = "dividend";
        const stockId = pick([...STOCKS, "nope"]);
        const last = prices[stockId] ?? 100;
        const perShare = pick<unknown>([int(1, 500) / 100, int(1, Math.round(last * 100)) / 100, last + 1, 0, 1.005]);
        const mode = rand();
        const payload = mode < 0.15 && sent.dividend!.length > 0
          ? pick(sent.dividend!)
          : { requestId: `d-${seed}-${step}`, stockId, perShare, ...(mode < 0.3 ? { preview: true } : {}) };
        const result = m.feed.dividend(payload);
        if (!result.fresh) outcome = "repeat";
        else {
          sent.dividend!.push(payload);
          const ps = payload.perShare as number;
          let credited = 0;
          let charged = 0;
          for (const was of pre.values()) {
            const q = was.holdings[stockId] ?? 0;
            const now = m.entities.get(was.id);
            if (q > 0) {
              credited += paise(q * ps);
              expect(paise(now.cash) - paise(was.cash), `${where}: ${was.id} dividend`).toBe(paise(q * ps));
              expect(now.debt).toBe(was.debt);
            } else if (q < 0) {
              const charge = paise(-q * ps);
              const paid = Math.min(charge, paise(availableTo(was, preResting).cash));
              charged += charge;
              expect(paise(was.cash) - paise(now.cash), `${where}: ${was.id} charge paid`).toBe(paid);
              expect(paise(now.debt) - paise(was.debt), `${where}: ${was.id} charge owed`).toBe(charge - paid);
            } else {
              expect(now).toEqual(was);
            }
            expect(now.holdings).toEqual(was.holdings);
          }
          expect(paise(result.preview.total)).toBe(credited);
          expect(paise(result.preview.charged)).toBe(charged);
          delta = credited - charged;
        }
      }
    } catch (error) {
      expectRefusal(error);
      outcome = "refused";
    }

    if (outcome === "accepted" && kind !== "switch" && kind !== "trading") {
      expect(m.pushed.length, `${where}: ${kind} pushes one write`).toBe(before.writes + 1);
      checkLastWrite(m, where);
    } else if (outcome !== "accepted") {
      // A refusal, a preview or a resend changes nothing at all.
      expect(stateOf(m), `${where}: ${kind} ${outcome} changed something`).toEqual(before);
    }
    if (outcome === "accepted") accepted[kind] = (accepted[kind] ?? 0) + 1;
    expectedNet += delta;
    checkInvariants(m, expectedNet, `${where} (${kind} ${outcome})`);
  }
  return { accepted };
}

describe("ledger conservation under random orders, shorts, loans, interest and dividends", () => {
  const SEEDS = Array.from({ length: 30 }, (_, i) => 1000 + i * 7919);

  const totals: Record<string, number> = {};

  it.each(SEEDS)("seed %i: 500 actions keep money and shares conserved", async (seed) => {
    const { accepted } = await run(seed, 500);
    // The run must have exercised the ledger, not just been refused throughout.
    expect(accepted.order ?? 0).toBeGreaterThan(50);
    for (const [kind, count] of Object.entries(accepted)) totals[kind] = (totals[kind] ?? 0) + count;
  });

  it("across the seeds, every kind of action was accepted at least once", () => {
    for (const kind of ["order", "cancel", "loan", "repay", "interest", "dividend", "switch"]) {
      expect(totals[kind] ?? 0, kind).toBeGreaterThan(0);
    }
  });
});

describe("ledger adversarial cases", () => {
  const order = (n: string, entityId: string, side: Order["side"], quantity: number, price?: number, stockId = "s1"): Order => ({
    id: n, entityId, stockId, side, type: price === undefined ? "market" : "limit", price, quantity,
    filledQuantity: 0, status: "open", createdAt: Date.now(),
  });

  it("a short opened with the switch on is covered with the switch off, back to zero", async () => {
    const m = await market(() => 80_000);
    const net = netPaise(m);
    m.bank.setMarginOn(true);
    m.orders.place(order("b1", "t1", "buy", 30, 100));
    m.orders.place(order("s1", "t0", "sell", 30, 100));
    expect(m.entities.get("t0").holdings.s1).toBe(-10);
    m.bank.setMarginOn(false);
    // A further short sale is refused with the switch off, and changes nothing.
    const before = stateOf(m);
    expect(() => m.orders.place(order("s2", "t0", "sell", 1, 100))).toThrow(OrderRejected);
    expect(stateOf(m)).toEqual(before);
    m.orders.place(order("a1", "t2", "sell", 10, 101));
    m.orders.place(order("c1", "t0", "buy", 10, 101));
    const t0 = m.entities.get("t0");
    expect(t0.holdings.s1).toBe(0);
    expect(t0.averageCost.s1).toBe(0);
    expect(t0.cash).toBe(80_000 + 30 * 100 - 10 * 101);
    checkInvariants(m, net, "covered");
  });

  it("interest pushes debt past the loan limit; a further borrow is refused and changes nothing", async () => {
    const m = await market(() => 80_000);
    const net = netPaise(m);
    m.bank.setMarginOn(true);
    m.bank.borrow("t0", { requestId: "l1", amount: LOAN_LIMIT });
    const { preview } = m.bank.interest({ requestId: "i1" });
    expect(preview.total).toBe(LOAN_LIMIT * INTEREST_RATE);
    expect(m.entities.get("t0").debt).toBe(LOAN_LIMIT * (1 + INTEREST_RATE));
    const before = stateOf(m);
    expect(() => m.bank.borrow("t0", { requestId: "l2", amount: 1 })).toThrow(OrderRejected);
    expect(stateOf(m)).toEqual(before);
    // Repaying still works, from free cash, capped at the debt.
    expect(m.bank.repay("t0", { requestId: "r1", amount: 1_000_000 }).amount).toBe(LOAN_LIMIT * (1 + INTEREST_RATE));
    checkInvariants(m, net - paise(LOAN_LIMIT * INTEREST_RATE), "after interest");
  });

  it("a short's dividend charge leaves a resting buy its reserved cash and puts the rest on debt", async () => {
    const m = await market((id) => (id === "t0" ? 1000 : 80_000));
    const net = netPaise(m);
    m.bank.setMarginOn(true);
    m.orders.place(order("b1", "t1", "buy", 120, 100));
    m.orders.place(order("s1", "t0", "sell", 120, 100)); // t0: -100 s1, cash 13,000
    m.orders.place(order("b2", "t0", "buy", 120, 100, "s2")); // rests, reserving 12,000
    const free = availableTo(m.entities.get("t0"), m.orders.resting()).cash;
    expect(free).toBe(1000);
    const result = m.feed.dividend({ requestId: "d1", stockId: "s1", perShare: 50 });
    const t0 = m.entities.get("t0");
    expect(t0.cash).toBe(13_000 - 1000);
    expect(t0.debt).toBe(5000 - 1000);
    expect(availableTo(t0, m.orders.resting()).cash).toBe(0);
    // Holders: t1 140, four others 20 each = 220 long shares; one short of 100.
    expect(result.preview.total).toBe(220 * 50);
    expect(result.preview.charged).toBe(100 * 50);
    checkInvariants(m, net + paise(220 * 50 - 100 * 50), "after dividend");
    // The resting buy can still settle in full.
    m.orders.place(order("a2", "t2", "sell", 20, 100, "s2"));
    expect(m.entities.get("t0").holdings.s2).toBe(40);
  });

  it("a resent loan, repayment, interest or dividend applies once, whatever its amount", async () => {
    const m = await market(() => 80_000);
    m.bank.setMarginOn(true);
    m.bank.borrow("t0", { requestId: "l1", amount: 5000 });
    m.bank.repay("t0", { requestId: "r1", amount: 1000 });
    m.bank.interest({ requestId: "i1" });
    m.feed.dividend({ requestId: "d1", stockId: "s1", perShare: 2 });
    const before = stateOf(m);
    expect(m.bank.borrow("t0", { requestId: "l1", amount: 9000 })).toEqual({ amount: 5000, fresh: false });
    expect(m.bank.repay("t0", { requestId: "r1", amount: 3000 })).toMatchObject({ amount: 1000, fresh: false });
    expect(m.bank.interest({ requestId: "i1" }).fresh).toBe(false);
    expect(m.feed.dividend({ requestId: "d1", stockId: "s2", perShare: 3 }).fresh).toBe(false);
    expect(stateOf(m)).toEqual(before);
    // The same request id from another team is that team's own request.
    m.bank.borrow("t1", { requestId: "l1", amount: 700 });
    // t1 was paid 20 x 2 on s1 above.
    expect(m.entities.get("t1")).toMatchObject({ cash: 80_740, debt: 700 });
  });

  it("a bot never borrows, never shorts and never sells past its holding", async () => {
    const m = await market(() => 80_000);
    m.bank.setMarginOn(true);
    const before = stateOf(m);
    expect(() => m.bank.borrow(BOT, { requestId: "x", amount: 10 })).toThrow(OrderRejected);
    expect(() => m.orders.place(order("b", BOT, "sell", STARTER_SHARES + 1, 100))).toThrow(OrderRejected);
    m.orders.place(order("bs", BOT, "sell", STARTER_SHARES, 120));
    expect(() => m.orders.place(order("bs2", BOT, "sell", 1, 130))).toThrow(OrderRejected);
    expect(stateOf(m).entities).toEqual(before.entities);
  });

  it("a short sale over the limit is refused whole, counting the sender's resting sells", async () => {
    const m = await market(() => 80_000);
    m.bank.setMarginOn(true);
    // s3 at 250: 20 held, so selling 220 is 200 short = 50,000, exactly the limit.
    m.orders.place(order("r1", "t0", "sell", 120, 260, "s3"));
    m.orders.place(order("r2", "t0", "sell", 100, 261, "s3"));
    const before = stateOf(m);
    expect(() => m.orders.place(order("r3", "t0", "sell", 1, 262, "s3"))).toThrow(OrderRejected);
    expect(stateOf(m)).toEqual(before);
  });
});

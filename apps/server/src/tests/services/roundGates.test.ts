import { afterEach, describe, expect, it, vi } from "vitest";
import { BREAK_MESSAGE, lockedMessage, shortLockedSellMessage, type Company, type FeatureKey } from "@trade-rush/shared";
import { BORROW_CLOSED, BOT_TICK_MS } from "../../config/constants.js";
import type { Write } from "../../db/repositories/saveWrite.js";
import { OrderRejected } from "../../domain/engine/rejection.js";
import type { Order } from "../../domain/engine/types.js";
import { FeedRejected } from "../../domain/market/news.js";
import { BankService } from "../../services/bankService.js";
import { BotService } from "../../services/botService.js";
import { EntityService } from "../../services/entityService.js";
import { FeedService } from "../../services/feedService.js";
import { GroupService } from "../../services/groupService.js";
import { HaltService } from "../../services/haltService.js";
import { NO_MARGIN_RISK, OrderService } from "../../services/orderService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import type { RoundGates } from "../../services/roundService.js";
import { WriteQueue } from "../../services/writeQueue.js";

vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));
vi.mock("../../db/repositories/entityRepo.js", () => ({ createFixed: vi.fn(async () => true), loadAll: vi.fn(async () => []) }));

const COMPANY: Company = { id: "s1", symbol: "NEXO", name: "Nexora", sector: "Test", risk: "low", profile: "Test", openingPrice: 100 };
const ALL: FeatureKey[] = ["rumours", "dividends", "loans", "shorting", "mergers"];
/** The session each feature opens in, as the tests word the locked message. */
const OPENS: Record<FeatureKey, 1 | 2 | 3> = { rumours: 2, dividends: 2, loans: 3, shorting: 3, mergers: 3 };

/** A stand-in for the round's gates: the named features are locked, in memory only. */
function gatesLocking(locked: Iterable<FeatureKey>): RoundGates & { locked: Set<FeatureKey> } {
  const set = new Set(locked);
  return {
    locked: set,
    check: (feature) => {
      if (set.has(feature)) throw new OrderRejected(lockedMessage(feature, OPENS[feature]));
    },
  };
}

let sequence = 0;
const order = (entityId: string, side: Order["side"], price: number, quantity = 1): Order => ({
  id: `o${(sequence += 1)}`, entityId, stockId: "s1", side, type: "limit", price, quantity, filledQuantity: 0, status: "open", createdAt: 0,
});

async function setup(locking: FeatureKey[]) {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  const gates = gatesLocking(locking);
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation(() => undefined);
  const entities = new EntityService(gates);
  entities.hydrate({ id: "alpha", cash: 100_000, debt: 0, holdings: { s1: 10 }, averageCost: { s1: 100 } });
  entities.hydrate({ id: "bravo", cash: 100_000, debt: 0, holdings: {}, averageCost: {} });
  // Enough teams that each bot is capitalised to trade.
  for (let i = 0; i < 28; i++) entities.hydrate({ id: `filler-${i}`, cash: 100_000, debt: 0, holdings: {}, averageCost: {} });
  const priceOf = () => 100;
  const requests = new RequestMemory();
  const bank: BankService = new BankService({
    entities, writes, priceOf, resting: () => orders.resting(), isBot: (id) => bots.isBot(id), requests, gates,
  });
  const orders: OrderService = new OrderService(entities, () => true, writes, {
    assertTradable: (stockId) => {
      groups.assertTradable();
      halts.assertTradable(stockId);
    },
    shortPolicy: (entityId) => bank.shortPolicy(entityId),
    risk: () => NO_MARGIN_RISK,
    buyRoom: () => null,
  });
  const feed = new FeedService({
    writes, entities, companies: [COMPANY], lastPrice: () => undefined, isTradingOpen: () => true, resting: () => orders.resting(), gates,
  });
  const groups: GroupService = new GroupService({
    feed, writes, requests: new RequestMemory(), isTradingOpen: () => true, entities, orders, priceOf, inCall: () => false, gates,
  });
  groups.loadTeams([
    { entityId: "alpha", name: "Alpha", teamCode: "alpha" },
    { entityId: "bravo", name: "Bravo", teamCode: "bravo" },
  ]);
  const halts = new HaltService({ companies: [COMPANY], priceOf, feed, writes, requests: new RequestMemory() });
  const bots: BotService = new BotService({
    orders, entities, feed, companies: [COMPANY], priceOf, writes, requests: new RequestMemory(),
    ids: { momentum: "momentum", contrarian: "contrarian" },
  });
  await orders.rehydrate("s1");
  await bots.ensureCreated();
  vi.mocked(writes.push).mockClear();
  return { gates, entities, orders, feed, bank, groups, halts, bots, writes };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const rumour = (requestId: string) => ({ requestId, headline: "Heard something" });

describe("FeedService gates", () => {
  it("refuses a locked rumour with the locked message as a FeedRejected, and never gates news", async () => {
    const { feed, writes } = await setup(["rumours"]);
    const refusal = new FeedRejected(lockedMessage("rumours", 2));
    expect(() => feed.post("rumour", rumour("r1"))).toThrow(refusal);
    expect(writes.push).not.toHaveBeenCalled();
    expect(feed.post("news", rumour("n1")).fresh).toBe(true);
  });

  it("returns the first answer to a repeated rumour even after rumours lock, and does not remember a refusal", async () => {
    const { feed, gates } = await setup([]);
    const first = feed.post("rumour", rumour("r1"));
    gates.locked.add("rumours");
    expect(feed.post("rumour", rumour("r1"))).toEqual({ item: first.item, fresh: false });
    expect(() => feed.post("rumour", rumour("r2"))).toThrow(FeedRejected);
    gates.locked.clear();
    expect(feed.post("rumour", rumour("r2")).fresh).toBe(true);
  });

  it("refuses a locked dividend, preview included, and pays once unlocked", async () => {
    const { feed, gates } = await setup(["dividends"]);
    const refusal = new FeedRejected(lockedMessage("dividends", 2));
    expect(() => feed.dividend({ requestId: "d1", stockId: "s1", perShare: 1 })).toThrow(refusal);
    expect(() => feed.dividend({ requestId: "d2", stockId: "s1", perShare: 1, preview: true })).toThrow(refusal);
    gates.locked.clear();
    expect(feed.dividend({ requestId: "d1", stockId: "s1", perShare: 1 }).fresh).toBe(true);
  });
});

describe("BankService gate", () => {
  it("gives the locked message, not BORROW_CLOSED, while loans are locked and margin is off", async () => {
    const { bank, entities } = await setup(["loans"]);
    expect(() => bank.borrow("alpha", { requestId: "l1", amount: 100 })).toThrow(new OrderRejected(lockedMessage("loans", 3)));
    expect(entities.get("alpha").debt).toBe(0);
  });

  it("falls back to BORROW_CLOSED once unlocked with margin off, and lends with margin on; a repeat gets its first answer", async () => {
    const { bank, gates } = await setup(["loans"]);
    gates.locked.clear();
    expect(() => bank.borrow("alpha", { requestId: "l1", amount: 100 })).toThrow(new OrderRejected(BORROW_CLOSED));
    bank.setMarginOn(true);
    expect(bank.borrow("alpha", { requestId: "l1", amount: 100 })).toEqual({ amount: 100, fresh: true });
    gates.locked.add("loans");
    expect(bank.borrow("alpha", { requestId: "l1", amount: 100 })).toEqual({ amount: 100, fresh: false });
    expect(() => bank.borrow("alpha", { requestId: "l2", amount: 100 })).toThrow(new OrderRejected(lockedMessage("loans", 3)));
  });
});

describe("short sale gate", () => {
  it("gives the locked message for a sale past the free holding, not the generic refusal", async () => {
    const { orders } = await setup(["shorting"]);
    expect(() => orders.place(order("alpha", "sell", 100, 11))).toThrow(new OrderRejected(shortLockedSellMessage(10)));
    expect(() => orders.place(order("bravo", "sell", 100, 1))).toThrow(new OrderRejected(shortLockedSellMessage(0)));
  });

  it("does not count shares in the team's own open sell orders as free", async () => {
    const { orders } = await setup(["shorting"]);
    orders.place(order("alpha", "sell", 100, 4));
    expect(() => orders.place(order("alpha", "sell", 100, 7))).toThrow(new OrderRejected(shortLockedSellMessage(6)));
  });

  it("leaves a team selling shares it owns unaffected", async () => {
    const { orders } = await setup(ALL);
    expect(orders.place(order("alpha", "sell", 100, 10)).order.status).toBe("open");
  });

  it("gives the generic refusal once shorting is unlocked but margin is off", async () => {
    const { orders, gates } = await setup(["shorting"]);
    gates.locked.clear();
    expect(() => orders.place(order("bravo", "sell", 100, 1))).toThrow(/cannot sell 1 share/);
  });
});

describe("GroupService gates", () => {
  it("refuses an invitation while mergers are locked, and accepts one after unlocking", async () => {
    const { groups, gates } = await setup(["mergers"]);
    groups.setBreak({ requestId: "b", on: true });
    await expect(groups.invite("alpha", "Bravo")).rejects.toThrow(new OrderRejected(lockedMessage("mergers", 3)));
    gates.locked.clear();
    await groups.invite("alpha", "Bravo");
    const invite = groups.state("bravo").invites.at(-1)!;
    gates.locked.add("mergers");
    expect(() => groups.respond("bravo", invite.id, true)).toThrow(new OrderRejected(lockedMessage("mergers", 3)));
    expect(groups.respond("bravo", invite.id, false).done).toMatch(/declined/);
  });
});

describe("circuit breakers and bots are never gated", () => {
  const tickBots = (bots: BotService) => {
    // Past the bots' quiet period, so they act.
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(BOT_TICK_MS);
      bots.tick();
    }
  };

  it("accepts bot orders outside a break with every feature locked", async () => {
    const { orders, bots } = await setup(ALL);
    const error = vi.spyOn(console, "error");
    tickBots(bots);
    expect(orders.resting().some(({ entityId }) => bots.isBot(entityId))).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("still halts and resumes a stock with every feature locked", async () => {
    const { orders, halts } = await setup(ALL);
    halts.halt({ requestId: "h", action: "halt", stockId: "s1" });
    expect(() => orders.place(order("bravo", "buy", 100))).toThrow(/halted by the organizers/);
    halts.halt({ requestId: "r", action: "resume", stockId: "s1" });
    expect(orders.place(order("bravo", "buy", 100)).order.status).toBe("open");
    halts.stop();
  });

  it("still refuses bots and humans during a break with every feature locked", async () => {
    const { orders, bots, groups } = await setup(ALL);
    groups.setBreak({ requestId: "b", on: true });
    const error = vi.spyOn(console, "error");
    tickBots(bots);
    expect(orders.resting().filter(({ entityId }) => bots.isBot(entityId))).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    expect(() => orders.place(order("bravo", "buy", 100))).toThrow(new OrderRejected(BREAK_MESSAGE));
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { BREAK_MESSAGE, GROUP_MAX_MEMBERS } from "@trade-rush/shared";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { BOT, endBreak, expectRefusal, market, NAMES, netPaise, own, paise, rid, startBreak, STOCKS, teams } from "../groupMarket.js";

vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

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

/** One seeded run of `steps` random actions, asserting after every one. */
async function run(seed: number, steps: number) {
  const rand = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  // Some teams start poor, so a loan soon calls them and some cannot merge.
  const m = await market([...NAMES.map(own), BOT].map((id) => ({
    id, cash: id !== BOT && rand() < 0.3 ? int(0, 3000) + int(0, 99) / 100 : 80_000 + int(0, 99) / 100,
    holdings: Object.fromEntries(STOCKS.map((s) => [s, int(10, 30)])),
  })));
  m.bank.setMarginOn(true);
  let expectedNet = netPaise(m.entities);
  const counts: Record<string, number> = {};
  const count = (key: string, by = 1) => (counts[key] = (counts[key] ?? 0) + by);

  for (let step = 0; step < steps; step += 1) {
    const where = `seed ${seed} step ${step}`;
    const roll = rand();
    let kind = "";
    let before: Map<string, number> | undefined = m.exposures();
    const tradesBefore = STOCKS.reduce((sum, s) => sum + m.orders.recentTrades(s).length, 0);
    const name = pick(NAMES);
    try {
      if (roll < 0.36) {
        kind = "order";
        // A team acts on the ledger its socket resolves to now, as the handlers do; a bot on its own.
        const entityId = rand() < 0.15 ? BOT : m.groups.actingLedger(own(name));
        const stockId = pick(STOCKS);
        const side = rand() < 0.5 ? "buy" : "sell";
        const type = rand() < 0.25 ? "market" : "limit";
        const quantity = rand() < 0.1 ? int(30, 200) : int(1, 25);
        const price = type === "limit" ? Math.max(0.01, Math.round(m.priceOf(stockId) * (0.95 + rand() * 0.1) * 100) / 100) : undefined;
        const onBreak = m.groups.onBreak;
        try {
          m.orders.place(m.order(entityId, side, quantity, price, stockId));
        } catch (error) {
          if (onBreak) expect(error, `${where}: refused for the break`).toEqual(new OrderRejected(BREAK_MESSAGE));
          throw error;
        }
        expect(onBreak, `${where}: an order was accepted during a break`).toBe(false);
        if (rand() < 0.7) vi.advanceTimersByTime(0);
      } else if (roll < 0.42) {
        kind = "cancel";
        const resting = m.orders.resting();
        if (resting.length === 0) continue;
        const target = pick(resting);
        m.orders.cancel(target.stockId, target.id, target.entityId);
      } else if (roll < 0.49) {
        kind = rand() < 0.7 ? "loan" : "repay";
        const ledger = m.groups.actingLedger(own(name));
        const payload = { requestId: rid(kind), amount: int(1, 60_000) + int(0, 99) / 100 };
        if (kind === "loan") m.bank.borrow(ledger, payload);
        else m.bank.repay(ledger, payload);
      } else if (roll < 0.51) {
        kind = "switch";
        m.bank.setMarginOn(!m.bank.marginOn);
      } else if (roll < 0.56) {
        kind = "check";
        m.calls.check();
      } else if (roll < 0.58) {
        kind = "interest";
        const { preview } = m.bank.interest({ requestId: rid("interest") });
        expectedNet -= paise(preview.total);
      } else if (roll < 0.6) {
        kind = "dividend";
        const { preview } = m.feed.dividend({ requestId: rid("dividend"), stockId: pick(STOCKS), perShare: int(1, 300) / 100 });
        expectedNet += paise(preview.total) - paise(preview.charged);
      } else if (roll < 0.68) {
        // Often enough that most of a run's merges and splits find a break.
        kind = m.groups.onBreak ? "breakEnd" : "breakStart";
        if (rand() < (m.groups.onBreak ? 0.4 : 0.7)) continue;
        m.groups.setBreak({ requestId: rid("break"), on: !m.groups.onBreak });
      } else if (roll < 0.8) {
        kind = "invite";
        before = undefined;
        // Usually the captain; sometimes a member, who is refused.
        const from = rand() < 0.8 ? m.captainOf(name) : own(name);
        await m.groups.invite(from, pick(NAMES));
      } else if (roll < 0.97) {
        kind = "respond";
        before = undefined;
        const { invites } = m.groups.state(own(name));
        if (invites.length === 0) continue;
        const responder = rand() < 0.85 ? m.captainOf(name) : own(name);
        const outcome = m.groups.respond(responder, pick(invites).id, rand() < 0.85);
        if (outcome.item) kind = "merge";
      } else {
        kind = "split";
        before = undefined;
        if (rand() < 0.75) m.groups.split(rand() < 0.85 ? m.captainOf(name) : own(name), rid("split"));
        else await m.groups.splitByName({ requestId: rid("split"), teamName: name });
      }
      count(kind);
    } catch (error) {
      expectRefusal(error);
      count(`${kind} refused`);
    }
    m.verify(expectedNet, `${where} (${kind})`, before);
    count("trades", STOCKS.reduce((sum, s) => sum + m.orders.recentTrades(s).length, 0) - tradesBefore);
    count("largestGroup", Math.max(0, ...NAMES.map((t) => m.groups.memberCount(m.groups.ledgerOf(own(t))))) === GROUP_MAX_MEMBERS ? 1 : 0);
    if (step % 50 === 49) {
      await m.expectSameAfterRestart(`${where} (restart)`);
      count("restarts");
    }
  }
  const items = m.pushed.flatMap((w) => ("feed" in w && "details" in w.feed.item ? [w.feed.item] : []));
  count("callRepayments", items.filter((item) => item.type === "repay" && "call" in item.details).length);
  const moves = m.pushed.flatMap((w) => ("group" in w ? [w.group] : []));
  count("shortsMoved", moves.filter((g) => [g.group, ...g.ledgers].some((e) => Object.values(e.holdings).some((q) => q < 0))).length);
  count("debtSplit", moves.filter((g) => g.type === "split" && g.ledgers.some((e) => e.debt > 0)).length);
  return counts;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("conservation through merges, splits and breaks", () => {
  const SEEDS = Array.from({ length: 16 }, (_, i) => 7177 + i * 104_729);
  const totals: Record<string, number> = {};

  it.each(SEEDS)("seed %i: 600 actions conserve money net of debt and every share, nothing negative, cap and break hold", async (seed) => {
    const counts = await run(seed, 600);
    for (const [kind, value] of Object.entries(counts)) totals[kind] = (totals[kind] ?? 0) + value;
  });

  it("across the seeds, teams merged and split, the break refused orders, and calls, loans, interest and dividends ran", () => {
    for (const kind of [
      "merge", "split", "order", "order refused", "trades", "loan", "repay", "interest", "dividend", "breakStart", "breakEnd",
      "invite refused", "respond refused", "split refused", "largestGroup", "callRepayments", "restarts", "shortsMoved", "debtSplit",
    ]) {
      expect(totals[kind] ?? 0, kind).toBeGreaterThan(0);
    }
  });
});

/** The spec's division of a whole count: each part floored, the remainder to the largest share (earliest on a tie). */
function divided(total: number, shares: number[]): number[] {
  const parts = shares.map((share) => Math.floor(Math.abs(total) * share));
  const largest = shares.indexOf(Math.max(...shares));
  parts[largest]! += Math.abs(total) - parts.reduce((sum, part) => sum + part, 0);
  return parts.map((part) => (total < 0 && part > 0 ? -part : part));
}

describe("merges and splits, adversarial cases", () => {
  it("splits debt above cash, shorts, odd shares and odd paise, and gives a member who brought almost nothing almost nothing", async () => {
    // Alpha: 1,000.01 - 5,000.03 + 37 x 100 - 7 x 40 + 3 x 250 = 169.98. Bravo: 333.33 + 500 + 250 = 1,083.33. Charlie: 0.01.
    const m = await market(teams({
      Alpha: { cash: 1000.01, debt: 5000.03, holdings: { s1: 37, s2: -7, s3: 3 } },
      Bravo: { cash: 333.33, holdings: { s1: 5, s3: 1 } },
      Charlie: { cash: 0.01 },
    }));
    const net = netPaise(m.entities);
    startBreak(m);
    await m.merge("Alpha", "Bravo");
    await m.merge("Alpha", "Charlie");
    m.verify(net, "merged");
    const groupId = m.groups.ledgerOf(own("Alpha"));
    const group = structuredClone(m.entities.get(groupId));
    expect(group).toEqual({
      id: groupId, cash: 1333.35, debt: 5000.03, holdings: { s1: 42, s2: -7, s3: 4 },
      averageCost: { s1: 100, s2: 40, s3: 250 },
    });
    const shares = m.groups.state(own("Charlie")).members.map((member) => member.share);
    expect(shares.map((share) => share * 1253.32)).toEqual([169.98, 1083.33, 0.01].map((v) => expect.closeTo(v, 6)));

    const split = m.groups.split(own("Alpha"), rid("split"));
    expect(split.affected).toEqual(["Alpha", "Bravo", "Charlie"].map(own));
    m.verify(net, "split");

    const parts = ["Alpha", "Bravo", "Charlie"].map((name) => m.entities.get(own(name)));
    const cash = divided(paise(group.cash), shares);
    const debt = divided(paise(group.debt), shares);
    parts.forEach((part, i) => {
      expect(paise(part.cash), `cash ${i}`).toBe(cash[i]);
      expect(paise(part.debt), `debt ${i}`).toBe(debt[i]);
      for (const s of STOCKS) expect(part.holdings[s], `${s} ${i}`).toBe(divided(group.holdings[s]!, shares)[i]);
      // A short is divided as a short: nobody comes out long a stock the group was short.
      expect(part.holdings.s2!, `short ${i}`).toBeLessThanOrEqual(0);
      expect(part.averageCost).toEqual(Object.fromEntries(STOCKS.map((s) => [s, part.holdings[s] === 0 ? 0 : group.averageCost[s]])));
    });
    // Bravo, the largest, has the odd paise and shares. Charlie brought 0.01 of 1,253.32: no shares, and a
    // few paise of cash and of debt, each rounded down on its own.
    expect(parts[2]).toMatchObject({ cash: 0.01, debt: 0.03, holdings: { s1: 0, s2: 0, s3: 0 } });
    expect(parts.slice(0, 2).every((part) => part.debt > part.cash)).toBe(true);
    expect(m.entities.get(groupId)).toMatchObject({ cash: 0, debt: 0, holdings: { s1: 0, s2: 0, s3: 0 } });
    await m.expectSameAfterRestart("after the split");
  });

  it("refuses a team worth exactly nothing in paise, though floating point leaves its value a hair above zero", async () => {
    // Charlie: 8,106.81 - 8,314.43 + 2 x 103.81 is 0 in paise but 1.1e-13 in floating point. Joined last
    // to this group of two, its share came out -2.2e-16, and the split then gave it -0.01 cash, -0.01
    // debt and a short of 1 share.
    expect(8106.81 - 8314.43 + 2 * 103.81).toBeGreaterThan(0);
    const m = await market(teams({
      Alpha: { cash: 11_337.66 },
      Bravo: { cash: 66_818.88 },
      Charlie: { cash: 8106.81, debt: 8314.43, holdings: { s1: 2 } },
    }), { s1: 103.81, s2: 40, s3: 250 });
    const net = netPaise(m.entities);
    startBreak(m);
    await m.merge("Alpha", "Bravo");
    const before = structuredClone(m.entities.all());
    const refusal = new OrderRejected("Charlie is worth nothing or less and cannot merge.");
    await expect(m.groups.invite(own("Alpha"), "Charlie")).rejects.toThrow(refusal);
    await expect(m.groups.invite(own("Charlie"), "Alpha")).rejects.toThrow(refusal);
    expect(m.entities.all()).toEqual(before);
    expect(m.groups.ledgerOf(own("Charlie"))).toBe(own("Charlie"));
    m.groups.split(own("Alpha"), rid("split"));
    m.verify(net, "refused, then split");
  });

  it("refuses an invitation accepted after the break ended, and in the next break, moving nothing", async () => {
    const m = await market(teams());
    const net = netPaise(m.entities);
    startBreak(m);
    await m.groups.invite(own("Alpha"), "Bravo");
    const [invite] = m.groups.state(own("Bravo")).invites;
    endBreak(m);
    const before = structuredClone(m.entities.all());
    expect(() => m.groups.respond(own("Bravo"), invite!.id, true)).toThrow(new OrderRejected("Teams can merge only during a market break."));
    startBreak(m);
    expect(() => m.groups.respond(own("Bravo"), invite!.id, true)).toThrow(new OrderRejected("This invitation is no longer open."));
    expect(m.entities.all()).toEqual(before);
    expect(m.groups.ledgerOf(own("Bravo"))).toBe(own("Bravo"));
    expect(m.pushed.some((write) => "group" in write)).toBe(false);
    m.verify(net, "after the break");
  });

  /** Alpha: 1,000 + 100 x 100 = 11,000 against 8,000, below 1.5: called. Golf only makes prices. */
  const calledAlpha = () => market(teams({
    Alpha: { cash: 1000, debt: 8000, holdings: { s1: 100 } },
    Golf: { cash: 0, holdings: { s1: 500 } },
    Hotel: { cash: 1_000_000 },
  }));

  it("refuses to merge a team in a margin call, at invite and at accept, until the call ends", async () => {
    const m = await calledAlpha();
    const net = netPaise(m.entities);
    // Nobody bids: the call starts and can only repay the free 1,000.
    expect(m.calls.check()).toMatchObject([{ repaid: 1000, sold: [], finished: false }]);
    expect(m.calls.inCall(own("Alpha"))).toBe(true);
    startBreak(m);
    const refusal = new OrderRejected("Alpha is in a margin call and cannot merge until it ends.");
    await expect(m.groups.invite(own("Alpha"), "Bravo")).rejects.toThrow(refusal);
    await expect(m.groups.invite(own("Bravo"), "Alpha")).rejects.toThrow(refusal);
    // Invited before the call, accepted during it.
    endBreak(m);
    m.calls.check();
    m.verify(net, "called");
    m.entities.commit([{ ...m.entities.get(own("Alpha")) }]);
    startBreak(m);
    expect(m.calls.inCall(own("Alpha"))).toBe(true);
    await m.groups.invite(own("Charlie"), "Delta");
    await expect(m.groups.invite(own("Charlie"), "Alpha")).rejects.toThrow(refusal);
    m.verify(net, "refused");

    // After the break a bid lets the call sell and finish; then Alpha may merge.
    endBreak(m);
    m.orders.place(m.order(own("Hotel"), "buy", 100, 100));
    expect(m.calls.check()).toMatchObject([{ finished: true }]);
    expect(m.calls.inCall(own("Alpha"))).toBe(false);
    startBreak(m);
    await m.merge("Bravo", "Alpha");
    expect(m.groups.ledgerOf(own("Alpha"))).toBe(m.groups.ledgerOf(own("Bravo")));
    m.verify(net, "merged after the call");
  });

  it("a margin check scheduled by a trade and run after a merge acts on the group ledger, never the emptied one", async () => {
    // Bravo: 500 + 40 x 100 = 4,500 against 3,000, at exactly 1.5. A trade at 95 calls it; the check waits a turn.
    const m = await market(teams({
      Bravo: { cash: 500, debt: 3000, holdings: { s1: 40 } },
      Golf: { cash: 1_000_000, holdings: { s1: 500 } },
    }));
    const net = netPaise(m.entities);
    m.orders.place(m.order(own("Golf"), "sell", 1, 95));
    m.orders.place(m.order(own("Hotel"), "buy", 1, 95));
    expect(m.calls.inCall(own("Bravo"))).toBe(false);
    startBreak(m);
    // Before the scheduled check runs: Bravo is not yet in a call, so it may merge.
    await m.merge("Alpha", "Bravo");
    const groupId = m.groups.ledgerOf(own("Bravo"));
    vi.advanceTimersByTime(0);
    // The group (10,000 + 500 + 40 x 95 against 3,000) is not called; the emptied Bravo owes nothing.
    expect(m.calls.inCall(groupId)).toBe(false);
    expect(m.calls.inCall(own("Bravo"))).toBe(false);
    expect(m.calls.recent(own("Bravo"))).toEqual([]);
    m.verify(net, "after the check");
  });

  it("a forced sale during a break is refused like any order, waits, and executes once the break ends", async () => {
    const m = await calledAlpha();
    const net = netPaise(m.entities);
    const bid = m.orders.place(m.order(own("Hotel"), "buy", 100, 100)).order;
    startBreak(m);
    // Only the free cash is repaid; the bid is there but the sale waits.
    expect(m.calls.check()).toMatchObject([{ repaid: 1000, sold: [], finished: false }]);
    expect(m.entities.get(own("Alpha"))).toMatchObject({ cash: 0, debt: 7000, holdings: { s1: 100 } });
    expect(m.orders.resting()).toEqual([bid]);
    expect(m.calls.check()).toEqual([]);
    m.verify(net, "on the break");

    endBreak(m);
    const [done] = m.calls.check();
    expect(done).toMatchObject({ sold: [{ stockId: "s1", quantity: expect.any(Number) }], finished: true });
    expect(m.entities.get(own("Alpha")).holdings.s1).toBeLessThan(100);
    expect(m.calls.inCall(own("Alpha"))).toBe(false);
    m.verify(net, "after the break");
  });
});

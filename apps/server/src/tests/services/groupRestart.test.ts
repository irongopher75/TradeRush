import { afterEach, describe, expect, it, vi } from "vitest";
import { BREAK_MESSAGE } from "@trade-rush/shared";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { endBreak, market, NAMES, netPaise, own, rid, startBreak, teams, type Market } from "../groupMarket.js";

// No database: the rows a restart reads are the writes the live services pushed (see groupMarket.ts).
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Teams with odd paise, shorts and debt, so a split has remainders to place. */
const seeds = () => teams({
  Alpha: { cash: 30_000.01, holdings: { s1: 10, s2: 7 } },
  Bravo: { cash: 9_000.03, holdings: { s1: 11, s3: -3 }, debt: 1_234.57 },
  Charlie: { cash: 12_345.67, holdings: { s2: -5, s3: 4 } },
  Delta: { cash: 777.77, holdings: { s1: 3 } },
  Golf: { cash: 1_000_000, holdings: { s1: 100 } },
});

/** The group's captain buys from Golf and sells to Hotel, so the group ledger has traded since it formed. */
function trade(m: Market, captain: string) {
  const ledger = m.groups.ledgerOf(own(captain));
  m.orders.place(m.order(own("Golf"), "sell", 3, 101, "s1"));
  expect(m.orders.place(m.order(ledger, "buy", 3, 101, "s1")).trades).toHaveLength(1);
  m.orders.place(m.order(own("Hotel"), "buy", 2, 99.5, "s1"));
  expect(m.orders.place(m.order(ledger, "sell", 2, 99.5, "s1")).trades).toHaveLength(1);
}

describe("membership and the break after a restart", () => {
  it("restores a break from its latest row: still on after a restart, refusing every order; off after it ends", async () => {
    const m = await market(seeds());
    startBreak(m);
    let restored = await m.expectSameAfterRestart("on a break");
    expect(restored.groups.onBreak).toBe(true);
    expect(() => restored.orders.place(m.order(own("Alpha"), "buy", 1, 100))).toThrow(new OrderRejected(BREAK_MESSAGE));
    expect(() => restored.orders.place(m.order(own("Golf"), "sell", 1, 100))).toThrow(new OrderRejected(BREAK_MESSAGE));
    endBreak(m);
    startBreak(m);
    endBreak(m);
    restored = await m.expectSameAfterRestart("after the break");
    expect(restored.groups.onBreak).toBe(false);
    expect(restored.orders.place(m.order(own("Alpha"), "buy", 1, 90)).order.status).toBe("open");
  });

  it("rebuilds a group after a merge, and its members again after a merge then a split", async () => {
    const m = await market(seeds());
    const net = netPaise(m.entities);
    startBreak(m);
    await m.merge("Alpha", "Bravo");
    let restored = await m.expectSameAfterRestart("merged");
    expect(restored.groups.state(own("Bravo"))).toMatchObject({ captain: "Alpha", isCaptain: false });
    expect(restored.groups.memberCount(restored.groups.ledgerOf(own("Alpha")))).toBe(2);
    // The break rows come back too: the restored group may split on this break.
    expect(restored.groups.onBreak).toBe(true);

    m.groups.split(own("Alpha"), rid("split"));
    restored = await m.expectSameAfterRestart("split");
    for (const name of NAMES) expect(restored.groups.ledgerOf(own(name))).toBe(own(name));
    m.verify(net, "split");
  });

  it("rebuilds a group merged again and again, its captain changing, and splits it after the restart as it would have without one", async () => {
    const m = await market(seeds());
    const net = netPaise(m.entities);
    startBreak(m);
    await m.merge("Alpha", "Bravo");
    endBreak(m);
    trade(m, "Alpha");
    startBreak(m);
    await m.merge("Charlie", "Delta");
    // Charlie's group invites Alpha's: Charlie leads all four.
    await m.merge("Charlie", "Alpha");
    endBreak(m);
    trade(m, "Charlie");
    startBreak(m);
    await m.merge("Charlie", "Echo");
    m.verify(net, "merged three times");
    expect(m.groups.memberCount(m.groups.ledgerOf(own("Bravo")))).toBe(5);
    expect(m.groups.state(own("Echo")).captain).toBe("Charlie");

    const restored = await m.expectSameAfterRestart("merged three times");
    // Each of the four merges made a new group ledger; only the last is in use.
    expect(new Set(m.rows.events.filter((e) => e.type === "merge").map((e) => e.payload.groupId)).size).toBe(4);

    const live = m.groups.split(own("Charlie"), rid("split"));
    const after = restored.groups.split(own("Charlie"), rid("split"));
    expect(after.affected).toEqual(live.affected);
    for (const e of m.entities.all()) expect(restored.entities.get(e.id), e.id).toEqual(e);
    for (const name of NAMES) expect(restored.groups.ledgerOf(own(name))).toBe(own(name));
    // The restored server's write would save the same ledgers.
    const write = (writes: typeof m.pushed) => writes.flatMap((w) => ("group" in w ? [w.group] : [])).at(-1)!;
    const { group, ledgers, payload } = write(m.pushed);
    expect(write(restored.saved)).toMatchObject({ type: "split", group, ledgers, payload });
    m.verify(net, "split");
  });
});

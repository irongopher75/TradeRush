import { describe, expect, it } from "vitest";
import { splitLedger } from "./demerge.js";
import { createEntity, type Entity } from "./entity.js";
import { mergeLedgers, mergeShares, netValue, type Share } from "./merge.js";

const ledger = (id: string, p: Partial<Entity>): Entity => ({ ...createEntity(id, 0), ...p });
const price = (stockId: string) => ({ A: 10, B: 20 })[stockId] ?? 0;

describe("netValue", () => {
  it("is cash plus longs minus shorts minus debt", () => {
    const e = ledger("e", { cash: 100, debt: 30, holdings: { A: 5, B: -2 } });
    expect(netValue(e, price)).toBe(100 - 30 + 50 - 40);
  });
});

describe("mergeLedgers", () => {
  it("adds cash and debt", () => {
    const m = mergeLedgers("g", ledger("a", { cash: 10, debt: 500 }), ledger("b", { cash: 0.07 }));
    expect(m).toMatchObject({ id: "g", cash: 10.07, debt: 500 });
  });

  it("nets long against short and clears the average when flat", () => {
    const a = ledger("a", { holdings: { A: 10 }, averageCost: { A: 12 } });
    const b = ledger("b", { holdings: { A: -10 }, averageCost: { A: 9 } });
    const m = mergeLedgers("g", a, b);
    expect(m.holdings.A).toBe(0);
    expect(m.averageCost.A).toBe(0);
  });

  it("keeps the surviving side's average after partial netting", () => {
    const a = ledger("a", { holdings: { A: 10 }, averageCost: { A: 12 } });
    const b = ledger("b", { holdings: { A: -4 }, averageCost: { A: 9 } });
    expect(mergeLedgers("g", a, b)).toMatchObject({ holdings: { A: 6 }, averageCost: { A: 12 } });
    expect(mergeLedgers("g", b, a)).toMatchObject({ holdings: { A: 6 }, averageCost: { A: 12 } });
    const c = ledger("c", { holdings: { A: -10 }, averageCost: { A: 9 } });
    const d = ledger("d", { holdings: { A: 4 }, averageCost: { A: 12 } });
    expect(mergeLedgers("g", c, d)).toMatchObject({ holdings: { A: -6 }, averageCost: { A: 9 } });
  });

  it("weights the average when both sides lean the same way", () => {
    const a = ledger("a", { holdings: { A: 10 }, averageCost: { A: 10 } });
    const b = ledger("b", { holdings: { A: 30 }, averageCost: { A: 20 } });
    expect(mergeLedgers("g", a, b).averageCost.A).toBe(17.5);
    const s = mergeLedgers("g", ledger("s", { holdings: { A: -1 }, averageCost: { A: 10 } }),
      ledger("t", { holdings: { A: -2 }, averageCost: { A: 20 } }));
    expect(s.averageCost.A).toBe(16.6667);
  });

  it("takes a stock held by one side only as it is", () => {
    const a = ledger("a", { holdings: { B: 3 }, averageCost: { B: 7 } });
    expect(mergeLedgers("g", a, ledger("b", {}))).toMatchObject({ holdings: { B: 3 }, averageCost: { B: 7 } });
  });
});

describe("mergeShares", () => {
  const sum = (s: Share[]) => s.reduce((t, x) => t + x.share, 0);

  it("splits two plain teams by net value", () => {
    const s = mergeShares([{ entityId: "a", share: 1 }], 300, [{ entityId: "b", share: 1 }], 100);
    expect(s).toEqual([{ entityId: "a", share: 0.75 }, { entityId: "b", share: 0.25 }]);
  });

  it("follows profit and loss for a group merging again, in joining order", () => {
    const group: Share[] = [{ entityId: "a", share: 0.5 }, { entityId: "b", share: 0.5 }];
    const s = mergeShares(group, 200, [{ entityId: "c", share: 1 }], 200);
    expect(s.map((x) => x.entityId)).toEqual(["a", "b", "c"]);
    expect(s.map((x) => x.share)).toEqual([0.25, 0.25, 0.5]);
    expect(sum(s)).toBeCloseTo(1, 12);
  });

  it("refuses a side with no value", () => {
    expect(() => mergeShares([{ entityId: "a", share: 1 }], 0, [{ entityId: "b", share: 1 }], 5)).toThrow();
  });
});

describe("splitLedger", () => {
  const thirds: Share[] = ["a", "b", "c"].map((entityId) => ({ entityId, share: 1 / 3 }));

  it("divides 100.01 cash by thirds, remainder to the earliest on a tie", () => {
    const parts = splitLedger(ledger("g", { cash: 100.01 }), thirds);
    expect(parts.map((p) => p.cash)).toEqual([33.35, 33.33, 33.33]);
  });

  it("divides 7 long and 7 short shares by half each way", () => {
    const half: Share[] = [{ entityId: "a", share: 0.5 }, { entityId: "b", share: 0.5 }];
    const long = splitLedger(ledger("g", { holdings: { A: 7 } }), half);
    expect(long.map((p) => p.holdings.A)).toEqual([4, 3]);
    const short = splitLedger(ledger("g", { holdings: { A: -7 } }), half);
    expect(short.map((p) => p.holdings.A)).toEqual([-4, -3]);
  });

  it("gives the remainder to the largest share", () => {
    const parts = splitLedger(ledger("g", { cash: 0.05 }), [
      { entityId: "a", share: 0.4 }, { entityId: "b", share: 0.6 },
    ]);
    expect(parts.map((p) => p.cash)).toEqual([0.02, 0.03]);
  });

  it("splits debt larger than cash and hands members the group's average", () => {
    const g = ledger("g", { cash: 10, debt: 500, holdings: { A: 3 }, averageCost: { A: 11 } });
    const parts = splitLedger(g, [{ entityId: "a", share: 0.5 }, { entityId: "b", share: 0.5 }]);
    expect(parts.map((p) => p.debt)).toEqual([250, 250]);
    expect(parts.map((p) => p.cash)).toEqual([5, 5]);
    expect(parts.every((p) => p.averageCost.A === 11)).toBe(true);
    expect(parts.map((p) => p.id)).toEqual(["a", "b"]);
  });
});

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

describe("merge then split", () => {
  it("conserves cash, debt and each stock's net shares over seeded random ledgers", () => {
    const rand = rng(7);
    const stocks = ["A", "B", "C"];
    for (let round = 0; round < 300; round++) {
      const make = (id: string) =>
        ledger(id, {
          cash: Math.round(rand() * 1_000_000) / 100,
          debt: Math.round(rand() * 200_000) / 100,
          holdings: Object.fromEntries(stocks.map((s) => [s, Math.floor(rand() * 41) - 20])),
          averageCost: Object.fromEntries(stocks.map((s) => [s, 5 + Math.floor(rand() * 90)])),
        });
      const a = make("a");
      const b = make("b");
      const merged = mergeLedgers("g", a, b);
      const shares = mergeShares(
        [{ entityId: "a", share: 1 }], 1 + rand() * 1000, [{ entityId: "b", share: 1 }], 1 + rand() * 1000);
      const parts = splitLedger(merged, shares);
      const paise = (f: (e: Entity) => number) => (es: Entity[]) => Math.round(es.reduce((t, e) => t + f(e), 0) * 100);
      expect(paise((e) => e.cash)(parts)).toBe(paise((e) => e.cash)([a, b]));
      expect(paise((e) => e.debt)(parts)).toBe(paise((e) => e.debt)([a, b]));
      for (const s of stocks) {
        expect(parts.reduce((t, e) => t + e.holdings[s]!, 0)).toBe(a.holdings[s]! + b.holdings[s]!);
      }
    }
  });
});

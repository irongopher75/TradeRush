import { describe, expect, it } from "vitest";
import type { Entity } from "../entities/entity.js";
import { parsePerShare, planDividend } from "./dividends.js";
import { FeedRejected } from "./news.js";

const entity = (id: string, cash: number, holdings: Record<string, number>, debt = 0): Entity => ({
  id, cash, debt, holdings, averageCost: Object.fromEntries(Object.keys(holdings).map((s) => [s, 100])),
});

describe("parsePerShare", () => {
  it("accepts whole paise up to the last price", () => {
    expect(parsePerShare(2.5, 100)).toBe(2.5);
    expect(parsePerShare(0.01, 100)).toBe(0.01);
    expect(parsePerShare(0.1, 100)).toBe(0.1);
    expect(parsePerShare(100, 100)).toBe(100);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "2.5", null, undefined, 0.001, 2.505])("refuses %s", (value) => {
    expect(() => parsePerShare(value, 100)).toThrow(FeedRejected);
  });

  it("refuses more than the last price, saying both", () => {
    expect(() => parsePerShare(100.01, 100)).toThrow(
      "₹100.01 per share is more than the last price of ₹100.00.",
    );
  });
});

describe("planDividend", () => {
  it("credits 20 shares at ₹0.10 as exactly ₹2.00", () => {
    const { credits, shares, total } = planDividend([entity("a", 1000.3, { s: 20 })], "s", 0.1);

    expect(credits).toEqual([{ entity: entity("a", 1002.3, { s: 20 }), quantity: 20, amount: 2 }]);
    expect(shares).toBe(20);
    expect(total).toBe(2);
  });

  it("gives whole paise for every holder, and totals them exactly", () => {
    const holders = [entity("a", 0.07, { s: 7 }), entity("b", 0.01, { s: 13 }), entity("c", 999.99, { s: 1 })];
    const { credits, total } = planDividend(holders, "s", 0.07);

    expect(credits.map(({ amount, entity: { cash } }) => [amount, cash])).toEqual([
      [0.49, 0.56], [0.91, 0.92], [0.07, 1000.06],
    ]);
    expect(total).toBe(1.47);
  });

  it("counts every holder once and skips anyone holding none", () => {
    const { credits, shares } = planDividend(
      [entity("a", 0, { s: 5 }), entity("b", 0, { s: 0 }), entity("c", 0, { other: 9 }), entity("d", 0, { s: 3 })],
      "s",
      1,
    );

    expect(credits.map((credit) => credit.entity.id)).toEqual(["a", "d"]);
    expect(shares).toBe(8);
  });

  it("changes only cash: debt, holdings and average costs stay as they were", () => {
    const before = entity("a", 500, { s: 10, other: 4 }, 250);
    const [credit] = planDividend([before], "s", 2.5).credits;

    expect(credit!.entity).toEqual({ ...before, cash: 525 });
    expect(before.cash).toBe(500);
  });

  it("pays on every share held, whether or not some are offered for sale", () => {
    // Holdings are what is held. Shares reserved by open sell orders are still held.
    const [credit] = planDividend([entity("a", 0, { s: 10 })], "s", 1).credits;
    expect(credit!.quantity).toBe(10);
  });

  it("plans nothing when nobody holds the company", () => {
    expect(planDividend([entity("a", 10, {})], "s", 1)).toEqual({ credits: [], shares: 0, total: 0 });
  });
});

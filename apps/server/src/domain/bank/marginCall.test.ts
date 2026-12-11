import { describe, expect, it } from "vitest";
import { CALL_TARGET_RATIO } from "@trade-rush/shared";
import type { Order } from "../engine/types.js";
import type { Entity } from "../entities/entity.js";
import type { PriceOf } from "./margin.js";
import { affordableQuantity, nextCallStep, repaymentNeeded, type CallInput } from "./marginCall.js";

const entity = (cash: number, holdings: Record<string, number> = {}, debt = 0): Entity => ({
  id: "a", cash, debt, holdings, averageCost: {},
});

const prices = (table: Record<string, number>): PriceOf => (stockId) => table[stockId] ?? 100;

const input = (team: Entity, freeCash: number, table: Record<string, number> = {}, skipped: string[] = []): CallInput => ({
  entity: team, freeCash, priceOf: prices(table), skipped: new Set(skipped),
});

const ask = (price: number, quantity: number, filledQuantity = 0): Order => ({
  id: `ask-${price}`, entityId: "other", stockId: "s", side: "sell", type: "limit", price, quantity, filledQuantity,
  status: "open", createdAt: 0,
});

describe("repaymentNeeded", () => {
  it("rounds up to the paisa and reaches the target once repaid", () => {
    const x = repaymentNeeded(149.99, 100);
    expect(x).toBe(33.35);
    expect((149.99 - x) / (100 - x)).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
  });

  it("is never more than the liabilities", () => {
    expect(repaymentNeeded(0, 100)).toBe(100);
  });

  it("is 0 at or above the target", () => {
    expect(repaymentNeeded(175, 100)).toBe(0);
    expect(repaymentNeeded(500, 100)).toBe(0);
  });

  it("reaches the target across awkward amounts", () => {
    for (const [a, l] of [[1000.01, 700.33], [12_345.67, 8000.01], [151.51, 101.01], [1, 0.99]] as const) {
      const x = repaymentNeeded(a, l);
      expect(x).toBeLessThan(l);
      expect((a - x) / (l - x)).toBeGreaterThanOrEqual(CALL_TARGET_RATIO);
      // A paisa less would not reach it.
      expect((a - x + 0.01) / (l - x + 0.01)).toBeLessThan(CALL_TARGET_RATIO);
    }
  });
});

describe("nextCallStep", () => {
  it("does nothing at exactly the target ratio", () => {
    expect(nextCallStep(input(entity(175, {}, 100), 175))).toBeNull();
  });

  it("does nothing with no liabilities", () => {
    expect(nextCallStep(input(entity(0, { l: 5 }), 0))).toBeNull();
  });

  it("repays debt from free cash before covering any short", () => {
    const team = entity(140, { s: -1 }, 50);
    // A = 140; L = 100; need = (175 - 140) / 0.75 = 46.67.
    expect(nextCallStep(input(team, 140, { s: 50 }))).toEqual({ kind: "repay", amount: 46.67 });
  });

  it("repays at most the debt and the free cash", () => {
    expect(nextCallStep(input(entity(100, {}, 100), 100))).toEqual({ kind: "repay", amount: 100 });
    expect(nextCallStep(input(entity(100, { l: 1 }, 100), 10, { l: 40 }))).toEqual({ kind: "repay", amount: 10 });
  });

  it("covers the largest short by value, not by quantity, with free cash once there is no debt", () => {
    const team = entity(200, { small: -10, big: -2 });
    // L = 10 x 5 + 2 x 60 = 170; A = 200; need = (297.5 - 200) / 0.75 = 130.
    expect(nextCallStep(input(team, 200, { small: 5, big: 60 }))).toEqual({
      kind: "cover", stockId: "big", budget: 130, maxQuantity: 2,
    });
    expect(nextCallStep(input(entity(200, { small: -1, big: -2 }), 120, { small: 5, big: 100 }))).toEqual({
      kind: "cover", stockId: "big", budget: 120, maxQuantity: 2,
    });
  });

  it("sells the largest long by value, not by quantity, with no free cash", () => {
    const team = entity(0, { many: 10, few: 5 }, 2000);
    // A = 1000 + 1500 = 2500; L = 2000; need = (3500 - 2500) / 0.75 = 1333.34 -> 5 shares at 300, all held.
    expect(nextCallStep(input(team, 0, { many: 100, few: 300 }))).toEqual({ kind: "sell", stockId: "few", quantity: 5 });
  });

  it("sells whole shares, enough for what is needed", () => {
    const team = entity(0, { l: 100 }, 1000);
    // A = 1300; L = 1000; need = (1750 - 1300) / 0.75 = 600 -> ceil(600 / 13) = 47.
    expect(nextCallStep(input(team, 0, { l: 13 }))).toEqual({ kind: "sell", stockId: "l", quantity: 47 });
  });

  it("does not round a share too many from float error", () => {
    // A = 0.9; L = 0.63; need = (1.1025 - 0.9) / 0.75 = 0.27, and 0.27 / 0.09 in floats is 3.0000000000000004.
    const team = entity(0, { l: 10 }, 0.63);
    expect(nextCallStep(input(team, 0, { l: 0.09 }))).toEqual({ kind: "sell", stockId: "l", quantity: 3 });
  });

  it("passes over skipped stocks", () => {
    const team = entity(0, { many: 10, few: 5 }, 2000);
    expect(nextCallStep(input(team, 0, { many: 100, few: 300 }, ["few"]))).toEqual({
      kind: "sell", stockId: "many", quantity: 10,
    });
    expect(nextCallStep(input(team, 0, { many: 100, few: 300 }, ["few", "many"]))).toBeNull();
  });

  it("covers past a skipped short to the next largest", () => {
    const team = entity(100, { big: -2, small: -1 });
    expect(nextCallStep(input(team, 100, { big: 100, small: 50 }, ["big"]))).toMatchObject({
      kind: "cover", stockId: "small", maxQuantity: 1,
    });
  });

  it("sells a long to raise cash for a short when there is no free cash", () => {
    const team = entity(0, { l: 3, s: -2 });
    expect(nextCallStep(input(team, 0, { l: 100, s: 100 }))).toEqual({ kind: "sell", stockId: "l", quantity: 1 });
  });

  it("sells nothing when there is no debt and every short is skipped", () => {
    const team = entity(0, { l: 3, s: -2 });
    expect(nextCallStep(input(team, 0, { l: 100, s: 100 }, ["s"]))).toBeNull();
  });

  it("does nothing for an entity with no cash and nothing to sell", () => {
    expect(nextCallStep(input(entity(0, {}, 500), 0))).toBeNull();
    expect(nextCallStep(input(entity(0, { s: -2 }), 0, { s: 100 }))).toBeNull();
  });

  it("ignores less than a paisa of free cash", () => {
    const team = entity(0.004, { l: 1 }, 100);
    expect(nextCallStep(input(team, 0.004, { l: 50 }))).toEqual({ kind: "sell", stockId: "l", quantity: 1 });
  });
});

describe("affordableQuantity", () => {
  it("walks levels best first and stops at the budget", () => {
    expect(affordableQuantity([ask(100, 10), ask(101, 10)], 1500, 100)).toBe(14);
  });

  it("stops at the most asked for", () => {
    expect(affordableQuantity([ask(100, 10), ask(101, 10)], 1_000_000, 12)).toBe(12);
  });

  it("counts only the unfilled part of each ask", () => {
    expect(affordableQuantity([ask(100, 10, 7), ask(101, 10)], 1_000_000, 100)).toBe(13);
  });

  it("spends the budget to the paisa", () => {
    expect(affordableQuantity([ask(0.1, 10), ask(0.2, 10)], 1.3, 100)).toBe(11);
  });

  it("finds nothing in an empty book or with no budget", () => {
    expect(affordableQuantity([], 1500, 10)).toBe(0);
    expect(affordableQuantity([ask(100, 10)], 99.99, 10)).toBe(0);
  });
});

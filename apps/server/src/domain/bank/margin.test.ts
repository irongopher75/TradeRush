import { describe, expect, it } from "vitest";
import { BORROW_CLOSED, MIN_LOAN, SHORT_LIMIT, shortLimitMessage } from "@trade-rush/shared";
import { OrderRejected } from "../engine/rejection.js";
import type { Order } from "../engine/types.js";
import { availableTo, type Entity } from "../entities/entity.js";
import {
  checkShort,
  exposure,
  isCalled,
  marginRatio,
  parseBorrow,
  parseRepay,
  planInterest,
  shortExposure,
  type PriceOf,
  type ShortPolicy,
} from "./margin.js";

const entity = (cash: number, holdings: Record<string, number> = {}, debt = 0, id = "a"): Entity => ({
  id, cash, debt, holdings, averageCost: {},
});

/** Last trade price where there is one, else the opening price, as the service will pass it. */
const prices = (table: Record<string, number>): PriceOf => (stockId) => table[stockId] ?? 100;

const sell = (stockId: string, quantity: number, filledQuantity = 0, id = "o"): Order => ({
  id, entityId: "a", stockId, side: "sell", type: "limit", price: 100, quantity, filledQuantity,
  status: filledQuantity > 0 ? "partial" : "open", createdAt: 0,
});

const policy = (table: Record<string, number> = {}): ShortPolicy => ({ enabled: true, priceOf: prices(table) });

describe("exposure", () => {
  it("adds cash and longs as assets, debt and shorts as liabilities", () => {
    const team = entity(1000, { l: 10, s: -5 }, 300);
    expect(exposure(team, prices({ l: 100, s: 50 }))).toEqual({
      longValue: 1000, shortValue: 250, assets: 2000, liabilities: 550,
    });
  });

  it("values a stock with no trade at the price it is given (its opening price)", () => {
    const opening: PriceOf = (stockId) => (stockId === "fresh" ? 42.5 : 0);
    expect(exposure(entity(0, { fresh: 2 }), opening).longValue).toBe(85);
  });

  it("keeps sums in whole paise", () => {
    const { longValue, assets } = exposure(entity(0.1, { a: 1, b: 1 }), prices({ a: 0.1, b: 0.2 }));
    expect(longValue).toBe(0.3);
    expect(assets).toBe(0.4);
  });
});

describe("marginRatio and isCalled", () => {
  it("has no ratio with no debt and no short", () => {
    expect(marginRatio(entity(500, { l: 3 }), prices({}))).toBeNull();
  });

  it("divides assets by liabilities", () => {
    expect(marginRatio(entity(1000, { l: 10, s: -5 }, 300), prices({ l: 100, s: 50 }))).toBeCloseTo(2000 / 550);
  });

  it("is not called at exactly 1.5 times liabilities, and is just below it", () => {
    expect(isCalled(entity(150, {}, 100), prices({}))).toBe(false);
    expect(isCalled(entity(149.99, {}, 100), prices({}))).toBe(true);
  });

  it("counts a short as a liability", () => {
    expect(isCalled(entity(149.99, { s: -1 }), prices({ s: 100 }))).toBe(true);
    expect(isCalled(entity(150, { s: -1 }), prices({ s: 100 }))).toBe(false);
  });

  it("never calls an entity with nothing borrowed or short, however little it has", () => {
    expect(isCalled(entity(0), prices({}))).toBe(false);
    expect(isCalled(entity(0.01, { l: 1 }), prices({ l: 0.01 }))).toBe(false);
  });
});

describe("shortExposure", () => {
  it("counts resting sells through the free holding", () => {
    const team = entity(0, { s: -10 });
    const free = availableTo(team, [sell("s", 20)]);
    expect(shortExposure(free, prices({ s: 100 }))).toBe(3000);
  });

  it("counts a long free holding as nothing", () => {
    expect(shortExposure(entity(0, { l: 50 }), prices({ l: 100 }))).toBe(0);
  });

  it("adds shorts across stocks", () => {
    const team = entity(0, { a: -10, b: -3, c: 7, d: -1 });
    expect(shortExposure(team, prices({ a: 100, b: 33.33, c: 1000, d: 0.01 }))).toBe(1100);
  });
});

describe("checkShort", () => {
  it("never refuses a sell within the free holding, even over the limit elsewhere", () => {
    const team = entity(0, { l: 10, s: -1000 });
    expect(() => checkShort(team, sell("l", 10), policy({ s: 100 }))).not.toThrow();
  });

  it("accepts a short landing exactly on the limit", () => {
    expect(() => checkShort(entity(0), sell("s", SHORT_LIMIT / 100), policy({ s: 100 }))).not.toThrow();
  });

  it("refuses a paisa over the limit, saying how much is left", () => {
    const team = entity(0, { tiny: -1 });
    const order = sell("s", SHORT_LIMIT / 100);
    expect(() => checkShort(team, order, policy({ s: 100, tiny: 0.01 }))).toThrow(OrderRejected);
    expect(() => checkShort(team, order, policy({ s: 100, tiny: 0.01 }))).toThrow(shortLimitMessage(49_999.99));
  });

  it("counts only the part of the sell beyond what is held", () => {
    const team = entity(0, { s: 100 });
    expect(() => checkShort(team, sell("s", 600), policy({ s: 100 }))).not.toThrow();
    expect(() => checkShort(team, sell("s", 601), policy({ s: 100 }))).toThrow(shortLimitMessage(SHORT_LIMIT));
  });

  it("leaves room for 5,000 only after two resting short sells worth 45,000", () => {
    const free = availableTo(entity(0), [sell("s", 200, 0, "r1"), sell("s", 250, 0, "r2")]);
    expect(() => checkShort(free, sell("s", 50), policy({ s: 100 }))).not.toThrow();
    expect(() => checkShort(free, sell("s", 51), policy({ s: 100 }))).toThrow(shortLimitMessage(5000));
  });

  it("says the limit is used up when nothing is left", () => {
    expect(() => checkShort(entity(0, { s: -500 }), sell("s", 1), policy({ s: 100 }))).toThrow(
      shortLimitMessage(0),
    );
  });

  it("counts only the unfilled part of a partly filled sell", () => {
    expect(() => checkShort(entity(0), sell("s", 600, 100), policy({ s: 100 }))).not.toThrow();
  });
});

describe("parseBorrow", () => {
  it("refuses while margin trading is off", () => {
    expect(() => parseBorrow(100, 0, false)).toThrow(BORROW_CLOSED);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "100", null, undefined, 0.001])("refuses %s", (amount) => {
    expect(() => parseBorrow(amount, 0, true)).toThrow(OrderRejected);
    expect(() => parseBorrow(amount, 0, true)).toThrow("Enter an amount above ₹0, in whole paise.");
  });

  it("allows debt up to the limit and no further", () => {
    expect(parseBorrow(10_000, 90_000, true)).toBe(10_000);
    expect(() => parseBorrow(10_000.01, 90_000, true)).toThrow("You can borrow up to ₹10,000.00 more.");
  });

  it("refuses a loan under the smallest one", () => {
    expect(parseBorrow(MIN_LOAN, 0, true)).toBe(MIN_LOAN);
    expect(() => parseBorrow(MIN_LOAN - 0.01, 0, true)).toThrow(new OrderRejected("The smallest loan is ₹100.00."));
  });

  it("says nothing more can be borrowed when debt is already past the limit", () => {
    expect(() => parseBorrow(1, 100_500, true)).toThrow("You can borrow up to ₹0.00 more.");
  });
});

describe("parseRepay", () => {
  it("repays what is asked when debt and free cash cover it, switch or not", () => {
    expect(parseRepay(100, 500, 1000)).toBe(100);
  });

  it("caps at the debt and at free cash", () => {
    expect(parseRepay(1000, 250.5, 5000)).toBe(250.5);
    expect(parseRepay(1000, 5000, 300.25)).toBe(300.25);
  });

  it("refuses with no loan", () => {
    expect(() => parseRepay(100, 0, 1000)).toThrow("You have no loan to repay.");
  });

  it("refuses with no free cash", () => {
    expect(() => parseRepay(100, 500, 0)).toThrow("You have no free cash to repay with.");
    expect(() => parseRepay(100, 500, 0.004)).toThrow("You have no free cash to repay with.");
  });

  it.each([0, -1, Number.NaN, "100", 0.001])("refuses %s", (amount) => {
    expect(() => parseRepay(amount, 500, 1000)).toThrow("Enter an amount above ₹0, in whole paise.");
  });
});

describe("planInterest", () => {
  it("charges 2% of 1,234.56 as 24.69, adding it to debt only", () => {
    const team = entity(777.77, { l: 3 }, 1234.56);
    const { charges, total } = planInterest([team], 0.02);
    expect(charges).toEqual([{ entity: { ...team, debt: 1259.25 }, amount: 24.69 }]);
    expect(total).toBe(24.69);
    expect(team.debt).toBe(1234.56);
  });

  it("skips entities with no debt", () => {
    const { charges, total } = planInterest([entity(100), entity(100, {}, 0, "b")], 0.02);
    expect(charges).toEqual([]);
    expect(total).toBe(0);
  });

  it("totals in whole paise", () => {
    const debtors = [entity(0, {}, 5, "a"), entity(0, {}, 10, "b"), entity(0, {}, 0.5, "c")];
    const { charges, total } = planInterest(debtors, 0.02);
    expect(charges.map(({ amount }) => amount)).toEqual([0.1, 0.2, 0.01]);
    expect(total).toBe(0.31);
  });
});

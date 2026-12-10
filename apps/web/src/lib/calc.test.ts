import type { Order, OrderSide } from "@trade-rush/shared";
import { describe, expect, it } from "vitest";
import { changeFrom, estimateFill, portfolioValue, toPaise, trendOf, withoutOwn } from "./calc";

function own(side: OrderSide, price: number, quantity: number, filledQuantity = 0): Order {
  return {
    id: `${side}-${price}-${quantity}`,
    entityId: "me",
    stockId: "a",
    side,
    type: "limit",
    price,
    quantity,
    filledQuantity,
    status: filledQuantity ? "partial" : "open",
    createdAt: 0,
  };
}

describe("toPaise", () => {
  it("drops the residue of floating point arithmetic", () => {
    expect(toPaise(3.3 - 1.1 * 3)).toBe(0);
    expect(toPaise(0.1 + 0.2)).toBe(0.3);
    expect(toPaise(-200.004)).toBe(-200);
  });
});

describe("portfolioValue", () => {
  const portfolio = {
    id: "e",
    cash: 80000,
    debt: 0,
    holdings: { a: 20 },
    averageCost: { a: 200 },
  };

  it("adds cash to shares at their current price", () => {
    expect(portfolioValue(portfolio, { a: 210 })).toBe(84200);
  });

  it("adds up every company held", () => {
    const two = { ...portfolio, holdings: { a: 20, b: 5 } };
    expect(portfolioValue(two, { a: 210, b: 100 })).toBe(84700);
  });

  it("takes away the debt and counts a short as owed", () => {
    const short = { ...portfolio, cash: 10000, debt: 2000, holdings: { a: -10 } };
    expect(portfolioValue(short, { a: 100 })).toBe(7000);
  });

  it("is exact to the paisa", () => {
    expect(portfolioValue({ ...portfolio, cash: 0, holdings: { a: 3 } }, { a: 1.1 })).toBe(3.3);
  });
});

describe("changeFrom", () => {
  it("is the fraction gained or lost since the earlier figure", () => {
    expect(changeFrom(101000, 100000)).toBeCloseTo(0.01);
    expect(changeFrom(90, 100)).toBeCloseTo(-0.1);
  });
});

describe("estimateFill", () => {
  const levels = [
    { price: 100, quantity: 2 },
    { price: 110, quantity: 5 },
  ];

  it("takes the best price first, then the next", () => {
    expect(estimateFill(levels, 4)).toEqual({ filled: 4, total: 420 });
  });

  it("totals exactly to the paisa, so a balance that just covers it is enough", () => {
    expect(estimateFill([{ price: 1.1, quantity: 3 }], 3).total).toBe(3.3);
  });

  it("stops at what is on offer", () => {
    expect(estimateFill(levels, 10)).toEqual({ filled: 7, total: 750 });
  });

  it("fills nothing from an empty book", () => {
    expect(estimateFill([], 4)).toEqual({ filled: 0, total: 0 });
  });
});

describe("withoutOwn", () => {
  it("drops a level made only of your own orders", () => {
    expect(withoutOwn([{ price: 100, quantity: 3 }], [own("sell", 100, 3)], "sell")).toEqual([]);
  });

  it("keeps what others offer at the same price", () => {
    const levels = [
      { price: 100, quantity: 10 },
      { price: 110, quantity: 4 },
    ];
    const mine = [own("sell", 100, 2), own("sell", 100, 3)];
    expect(withoutOwn(levels, mine, "sell")).toEqual([
      { price: 100, quantity: 5 },
      { price: 110, quantity: 4 },
    ]);
  });

  it("counts only the unfilled part of your order", () => {
    expect(withoutOwn([{ price: 100, quantity: 5 }], [own("sell", 100, 4, 3)], "sell")).toEqual([
      { price: 100, quantity: 4 },
    ]);
  });

  it("ignores your orders on the other side", () => {
    expect(withoutOwn([{ price: 100, quantity: 3 }], [own("buy", 100, 3)], "sell")).toEqual([
      { price: 100, quantity: 3 },
    ]);
  });
});

describe("trendOf", () => {
  it.each([
    [0.01, "up"],
    [-0.01, "down"],
    [0, "flat"],
    [-0, "flat"],
  ])("reads %d as %s", (change, trend) => {
    expect(trendOf(change)).toBe(trend);
  });
});

import { describe, expect, it } from "vitest";
import {
  buyingPower,
  canAffordBuy,
  canAffordSell,
  createEntity,
  holdingOf,
  settleTrade,
  type Entity,
} from "./entity.js";

describe("entity", () => {
  it("starts with the given cash, no holdings, and no debt", () => {
    const entity = createEntity("e1", 1000);
    expect(entity.cash).toBe(1000);
    expect(entity.debt).toBe(0);
    expect(holdingOf(entity, "STOCK")).toBe(0);
    expect(buyingPower(entity)).toBe(1000);
  });

  it("canAffordBuy reflects available cash", () => {
    const entity = createEntity("e1", 100);
    expect(canAffordBuy(entity, 100)).toBe(true);
    expect(canAffordBuy(entity, 101)).toBe(false);
  });

  it("canAffordSell reflects held quantity, no shorting", () => {
    const entity = { ...createEntity("e1", 0), holdings: { STOCK: 5 } };
    expect(canAffordSell(entity, "STOCK", 5)).toBe(true);
    expect(canAffordSell(entity, "STOCK", 6)).toBe(false);
  });
});

describe("settleTrade", () => {
  it("moves cash and shares between buyer and seller", () => {
    const buyer = createEntity("buyer", 1000);
    const seller = { ...createEntity("seller", 0), holdings: { STOCK: 10 } };

    const { buyer: updatedBuyer, seller: updatedSeller } = settleTrade(buyer, seller, {
      stockId: "STOCK",
      price: 100,
      quantity: 4,
    });

    expect(updatedBuyer.cash).toBe(600);
    expect(holdingOf(updatedBuyer, "STOCK")).toBe(4);
    expect(updatedSeller.cash).toBe(400);
    expect(holdingOf(updatedSeller, "STOCK")).toBe(6);
  });

  it("throws and changes neither entity when the buyer can't afford it", () => {
    const buyer = createEntity("buyer", 50);
    const seller = { ...createEntity("seller", 0), holdings: { STOCK: 10 } };

    expect(() => settleTrade(buyer, seller, { stockId: "STOCK", price: 100, quantity: 1 })).toThrow(
      /cannot afford/,
    );
  });

  it("a seller may go below zero: 10 held, sells 15, holds -5, cash +15 x price", () => {
    const buyer = createEntity("buyer", 10_000);
    const seller = { ...createEntity("seller", 0), holdings: { STOCK: 10 }, averageCost: { STOCK: 90 } };

    const result = settleTrade(buyer, seller, { stockId: "STOCK", price: 100, quantity: 15 });
    expect(holdingOf(result.seller, "STOCK")).toBe(-5);
    expect(result.seller.cash).toBe(1500);
    expect(holdingOf(result.buyer, "STOCK")).toBe(15);
    expect(result.buyer.cash).toBe(8500);
  });

  it("a buyer without the cash still throws, and changes neither entity", () => {
    const buyer = createEntity("buyer", 50);
    const seller = { ...createEntity("seller", 0), holdings: { STOCK: -2 } };
    const before = structuredClone({ buyer, seller });

    expect(() => settleTrade(buyer, seller, { stockId: "STOCK", price: 100, quantity: 1 })).toThrow(/cannot afford/);
    expect({ buyer, seller }).toEqual(before);
  });

  it("rejects a trade with non-positive price or quantity, regardless of caller validation", () => {
    const buyer = createEntity("buyer", 1000);
    const seller = { ...createEntity("seller", 0), holdings: { STOCK: 10 } };

    expect(() => settleTrade(buyer, seller, { stockId: "STOCK", price: -100, quantity: 1 })).toThrow(
      /non-positive/,
    );
    expect(() => settleTrade(buyer, seller, { stockId: "STOCK", price: 100, quantity: 0 })).toThrow(
      /non-positive/,
    );
  });

  it("never leaves cash negative across a scripted sequence of trades", () => {
    let a: Entity = createEntity("a", 1000);
    let b: Entity = { ...createEntity("b", 1000), holdings: { STOCK: 5 } };

    // a buys 5 STOCK from b at 100
    ({ buyer: a, seller: b } = settleTrade(a, b, { stockId: "STOCK", price: 100, quantity: 5 }));
    expect(a.cash).toBe(500);
    expect(b.cash).toBe(1500);

    // b buys 2 STOCK back from a at 120
    ({ buyer: b, seller: a } = settleTrade(b, a, { stockId: "STOCK", price: 120, quantity: 2 }));
    expect(b.cash).toBe(1260);
    expect(a.cash).toBe(740);
    expect(holdingOf(a, "STOCK")).toBe(3);
    expect(holdingOf(b, "STOCK")).toBe(2);

    expect(a.cash).toBeGreaterThanOrEqual(0);
    expect(b.cash).toBeGreaterThanOrEqual(0);
  });
});

describe("average price paid", () => {
  it("averages the price paid across buys and keeps it on a sell", () => {
    const buyer = { ...createEntity("b", 10_000), holdings: { s: 20 }, averageCost: { s: 100 } };
    const seller = { ...createEntity("a", 0), holdings: { s: 100 }, averageCost: { s: 90 } };

    const bought = settleTrade(buyer, seller, { stockId: "s", price: 130, quantity: 10 });
    expect(bought.buyer.averageCost.s).toBe(110);
    expect(bought.seller.averageCost.s).toBe(90);
  });

  it("clears the average when the last share is sold", () => {
    const seller = { ...createEntity("a", 0), holdings: { s: 5 }, averageCost: { s: 90 } };
    const result = settleTrade(createEntity("b", 1000), seller, { stockId: "s", price: 100, quantity: 5 });
    expect(result.seller.averageCost.s).toBe(0);
  });

  it("keeps the average to 4 decimals, matching the database", () => {
    const buyer = { ...createEntity("b", 1000), holdings: { s: 2 }, averageCost: { s: 100 } };
    const seller = { ...createEntity("a", 0), holdings: { s: 1 } };
    const result = settleTrade(buyer, seller, { stockId: "s", price: 101, quantity: 1 });
    expect(result.buyer.averageCost.s).toBe(100.3333);
  });
});

describe("money precision", () => {
  it("keeps cash to whole paise across repeated trades, matching the database", () => {
    let buyer = createEntity("buyer", 1000);
    let seller: Entity = { ...createEntity("seller", 0), holdings: { STOCK: 3 } };
    for (let i = 0; i < 3; i += 1) {
      ({ buyer, seller } = settleTrade(buyer, seller, { stockId: "STOCK", price: 0.1, quantity: 1 }));
    }
    expect(buyer.cash).toBe(999.7);
    expect(seller.cash).toBe(0.3);
  });
});

describe("short positions", () => {
  const buyer = () => createEntity("buyer", 1_000_000);
  const sell = (seller: Entity, price: number, quantity: number) =>
    settleTrade(buyer(), seller, { stockId: "s", price, quantity }).seller;
  const buy = (holder: Entity, price: number, quantity: number) =>
    settleTrade(holder, { ...createEntity("seller", 0), holdings: { s: 1_000 } }, { stockId: "s", price, quantity }).buyer;

  it("a short sale from 0 sets the average to the fill price", () => {
    const short = sell(createEntity("a", 0), 100, 10);
    expect(holdingOf(short, "s")).toBe(-10);
    expect(short.averageCost.s).toBe(100);
  });

  it("a second short sale re-weights; a partial cover keeps it; a full cover clears it", () => {
    let short = sell(sell(createEntity("a", 0), 100, 10), 110, 10);
    expect(holdingOf(short, "s")).toBe(-20);
    expect(short.averageCost.s).toBe(105);
    short = buy(short, 90, 5);
    expect(holdingOf(short, "s")).toBe(-15);
    expect(short.averageCost.s).toBe(105);
    short = buy(short, 95, 15);
    expect(holdingOf(short, "s")).toBe(0);
    expect(short.averageCost.s).toBe(0);
  });

  it("a long of 5 sold 8 @ 120 ends at -3 with average 120", () => {
    const long = { ...createEntity("a", 0), holdings: { s: 5 }, averageCost: { s: 100 } };
    const after = sell(long, 120, 8);
    expect(holdingOf(after, "s")).toBe(-3);
    expect(after.averageCost.s).toBe(120);
    expect(after.cash).toBe(960);
  });

  it("a short of -3 bought 8 @ 90 ends at +5 with average 90", () => {
    const short = { ...createEntity("a", 1000), holdings: { s: -3 }, averageCost: { s: 120 } };
    const after = buy(short, 90, 8);
    expect(holdingOf(after, "s")).toBe(5);
    expect(after.averageCost.s).toBe(90);
    expect(after.cash).toBe(280);
  });

  it("keeps a short's average to 4 decimals and cash to whole paise", () => {
    let short = sell(createEntity("a", 0), 100, 2);
    short = sell(short, 101, 1);
    expect(short.averageCost.s).toBe(100.3333);
    for (let i = 0; i < 3; i += 1) short = sell(short, 0.1, 1);
    expect(short.cash).toBe(301.3);
  });
});

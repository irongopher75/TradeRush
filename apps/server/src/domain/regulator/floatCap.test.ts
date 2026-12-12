import { describe, expect, it } from "vitest";
import type { Order } from "../engine/types.js";
import type { Entity } from "../entities/entity.js";
import { buyRoom } from "./floatCap.js";

const entity = (id: string, shares: number): Entity => ({ id, cash: 0, debt: 0, holdings: { s: shares }, averageCost: {} });
const restingBuy = (entityId: string, quantity: number, filledQuantity = 0, stockId = "s"): Order => ({
  id: `o-${entityId}-${quantity}`, entityId, stockId, side: "buy", type: "limit", price: 10,
  quantity, filledQuantity, status: "open", createdAt: 0,
});

describe("buyRoom", () => {
  it("is a quarter of the float less what the ledger holds", () => {
    const x = entity("x", 30);
    expect(buyRoom(x, [x, entity("b", 370)], "s", [])).toBe(100 - 30); // float 400
  });

  it("allows exactly the cap and not one more", () => {
    const a = entity("a", 90);
    const everyone = [a, entity("b", 310)]; // float 400, cap 100
    expect(buyRoom(a, everyone, "s", [])).toBe(10);
  });

  it("counts the open part of the ledger's own resting buys, and nobody else's", () => {
    const a = entity("a", 50);
    const everyone = [a, entity("b", 350)];
    const resting = [restingBuy("a", 30, 10), restingBuy("b", 99), restingBuy("a", 5, 0, "other")];
    expect(buyRoom(a, everyone, "s", resting)).toBe(100 - 50 - 20);
  });

  it("lets a short cover first", () => {
    const a = entity("a", -20);
    const everyone = [a, entity("b", 420)]; // float 400, cap 100
    expect(buyRoom(a, everyone, "s", [])).toBe(120);
  });

  it("never drops below 40 shares of cap", () => {
    const a = entity("a", 0);
    expect(buyRoom(a, [a, entity("b", 100)], "s", [])).toBe(40);
  });

  it("is zero, not negative, for a ledger above the cap or with too many resting buys", () => {
    const a = entity("a", 300);
    expect(buyRoom(a, [a, entity("b", 100)], "s", [])).toBe(0);
    const b = entity("b", 90);
    expect(buyRoom(b, [b, entity("c", 310)], "s", [restingBuy("b", 50)])).toBe(0);
  });

  it("treats a stock nobody holds as empty", () => {
    const a: Entity = { id: "a", cash: 0, debt: 0, holdings: {}, averageCost: {} };
    expect(buyRoom(a, [a], "s", [])).toBe(40);
  });
});

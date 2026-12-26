import { describe, expect, it } from "vitest";
import type { Trade } from "@trade-rush/shared";
import { createMarks } from "../../services/marks.js";

const trade = (price: number, quantity: number, executedAt: number): Trade => ({
  id: `${price}-${executedAt}`,
  stockId: "s1",
  buyOrderId: "b",
  sellOrderId: "s",
  price,
  quantity,
  executedAt,
});

function setup() {
  const trades: Record<string, Trade[]> = {};
  const state = { closed: false };
  const markOf = createMarks({
    openingPrice: (stockId) => (stockId === "s1" ? 90 : 0),
    recentTrades: (stockId) => trades[stockId] ?? [],
    isClosed: () => state.closed,
  });
  return { trades, state, markOf };
}

describe("createMarks", () => {
  it("follows each new trade", () => {
    const { trades, markOf } = setup();
    expect(markOf("s1")).toBe(90);
    trades.s1 = [trade(100, 200, 1000)];
    expect(markOf("s1")).toBe(100);
    trades.s1 = [...trades.s1, trade(110, 200, 2000)];
    expect(markOf("s1")).toBe(105);
  });

  it("looks further back once the closing bell has rung, and returns if the organizer goes back", () => {
    const { trades, state, markOf } = setup();
    trades.s1 = [trade(80, 200, 0), trade(100, 200, 150_000)];
    expect(markOf("s1")).toBe(100);
    state.closed = true;
    expect(markOf("s1")).toBe(90);
    state.closed = false;
    expect(markOf("s1")).toBe(100);
  });
});

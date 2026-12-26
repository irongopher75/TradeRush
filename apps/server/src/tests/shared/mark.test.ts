import { describe, expect, it } from "vitest";
import { FINAL_MARK_WINDOW_MS, MARK_MIN_SHARES, MARK_WINDOW_MS, RECENT_TRADES_LIMIT, markOf } from "@trade-rush/shared";

const T0 = 1_000_000;
const trade = (price: number, quantity: number, executedAt = T0) => ({ price, quantity, executedAt });

describe("markOf", () => {
  it("is the opening price before the first trade", () => {
    expect(markOf([], 90)).toBe(90);
  });

  it("weighs each price by the shares traded at it", () => {
    expect(markOf([trade(100, 300), trade(110, 100)], 90)).toBe(102.5);
  });

  it("barely moves for one share, whatever its price", () => {
    // Two friends trade one share at the top of the band.
    expect(markOf([trade(98.99, 1)], 90)).toBe(90.09);
    expect(markOf([trade(90, 500), trade(98.99, 1)], 90)).toBe(90.02);
  });

  it("counts only the window before the last trade", () => {
    const trades = [trade(50, 1000, T0), trade(100, 200, T0 + MARK_WINDOW_MS), trade(110, 200, T0 + MARK_WINDOW_MS + 1)];
    expect(markOf(trades, 90)).toBe(105);
  });

  it("makes up a thin window from older trades, no further than the least it needs", () => {
    const trades = [trade(50, 1000, T0), trade(100, MARK_MIN_SHARES / 2, T0 + MARK_WINDOW_MS)];
    expect(markOf(trades, 90)).toBe(75);
  });

  it("takes a longer window at the final bell", () => {
    const trades = [trade(80, 200, T0), trade(100, 200, T0 + MARK_WINDOW_MS)];
    expect(markOf(trades, 90)).toBe(100);
    expect(markOf(trades, 90, FINAL_MARK_WINDOW_MS)).toBe(90);
  });

  it("reads no more trades than the server keeps, so a longer history gives the same price", () => {
    const kept = Array.from({ length: RECENT_TRADES_LIMIT }, () => trade(100, 1));
    expect(markOf([trade(10, 100_000), ...kept], 90)).toBe(markOf(kept, 90));
  });
});

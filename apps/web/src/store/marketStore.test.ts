import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Trade } from "@trade-rush/shared";
import { applyRecentTrades, applyTrade, marketStore, resetMarket } from "./marketStore";

const trade = (id: string, price: number): Trade => ({
  id,
  stockId: "a",
  buyOrderId: "b",
  sellOrderId: "s",
  price,
  quantity: 1,
  executedAt: 0,
});
const t1 = trade("t1", 100);
const t2 = trade("t2", 110);

beforeEach(resetMarket);

describe("marketStore", () => {
  it("does not repeat a trade already in the snapshot", () => {
    applyRecentTrades("a", [t1]);
    applyTrade(t1);
    applyTrade(t2);
    expect(marketStore.get().trades.a).toEqual([t1, t2]);
  });

  it("replaces the list with a newer snapshot after a reconnect", () => {
    applyTrade(t1);
    applyRecentTrades("a", [t1, t2]);
    expect(marketStore.get().trades.a).toEqual([t1, t2]);
  });

  it("tells subscribers about changes only", () => {
    const listener = vi.fn();
    const unsubscribe = marketStore.subscribe(listener);
    applyTrade(t1);
    applyTrade(t1);
    unsubscribe();
    applyTrade(t2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("forgets everything on reset", () => {
    applyTrade(t1);
    resetMarket();
    expect(marketStore.get()).toMatchObject({ trades: {}, portfolio: null, connected: false });
  });
});

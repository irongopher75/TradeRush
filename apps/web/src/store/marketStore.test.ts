import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MarginCallNotice, Trade } from "@trade-rush/shared";
import {
  addMarginCalls,
  applyGroup,
  defaultGroup,
  applyHalt,
  applyHalts,
  applyRecentTrades,
  applyTrade,
  dismissMarginCall,
  marketStore,
  resetMarket,
} from "./marketStore";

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

const notice = (id: string, at: number): MarginCallNotice => ({
  id,
  at,
  repaid: 10,
  sold: [],
  covered: [],
  ratioBefore: 1.4,
  ratioAfter: 1.8,
  finished: true,
});
const halt = (stockId: string) => ({ stockId, until: 61_000, reason: "breaker" as const });

beforeEach(() => {
  resetMarket();
  vi.useRealTimers();
});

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

  it("keeps a longer saved history through a later, shorter snapshot, oldest first", () => {
    const early = { ...trade("t0", 90), executedAt: -5 };
    applyRecentTrades("a", [early, t1]);
    applyRecentTrades("a", [t1, t2]);
    expect(marketStore.get().trades.a).toEqual([early, t1, t2]);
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

  it("replaces the halts with each snapshot and measures the server's clock against this one", () => {
    vi.useFakeTimers({ now: 10_000 });
    applyHalts({ halts: [halt("a"), halt("b")], serverNow: 12_500 });
    expect(marketStore.get().halts).toEqual({ a: halt("a"), b: halt("b") });
    expect(marketStore.get().clockOffset).toBe(2500);

    applyHalts({ halts: [halt("b")], serverNow: 9000 });
    expect(Object.keys(marketStore.get().halts)).toEqual(["b"]);
    expect(marketStore.get().clockOffset).toBe(-1000);
  });

  it("adds a halt and removes it when the update carries none", () => {
    vi.useFakeTimers({ now: 10_000 });
    applyHalt({ stockId: "a", halt: halt("a"), serverNow: 10_400 });
    expect(marketStore.get()).toMatchObject({ halts: { a: halt("a") }, clockOffset: 400 });
    applyHalt({ stockId: "a", halt: null, serverNow: 10_000 });
    expect(marketStore.get().halts).toEqual({});
  });

  it("keeps margin call notices oldest first, once each", () => {
    addMarginCalls([notice("n2", 2)]);
    addMarginCalls([notice("n1", 1), notice("n2", 2)]);
    expect(marketStore.get().marginCalls.map(({ id }) => id)).toEqual(["n1", "n2"]);
  });

  it("keeps a dismissed notice away when a reconnect sends it again", () => {
    addMarginCalls([notice("n1", 1), notice("n2", 2)]);
    dismissMarginCall("n1");
    expect(marketStore.get().marginCalls.map(({ id }) => id)).toEqual(["n2"]);
    addMarginCalls([notice("n1", 1), notice("n2", 2)]);
    expect(marketStore.get().marginCalls.map(({ id }) => id)).toEqual(["n2"]);
    expect(marketStore.get().dismissedCalls).toEqual(["n1"]);
  });

  it("forgets halts, notices and dismissals on reset", () => {
    applyHalts({ halts: [halt("a")], serverNow: Date.now() + 5 });
    addMarginCalls([notice("n1", 1), notice("n2", 2)]);
    dismissMarginCall("n1");
    resetMarket();
    expect(marketStore.get()).toMatchObject({
      halts: {},
      clockOffset: 0,
      marginCalls: [],
      dismissedCalls: [],
    });
  });
});

describe("group", () => {
  it("is unknown until the server speaks, and a team on its own by default", () => {
    expect(marketStore.get().group).toBeNull();
    expect(defaultGroup("Alpha")).toEqual({
      onBreak: false,
      captain: "Alpha",
      isCaptain: true,
      members: [],
      invites: [],
    });
  });

  it("is replaced whole by each state and forgotten on reset", () => {
    const state = { ...defaultGroup("Alpha"), onBreak: true };
    applyGroup(state);
    expect(marketStore.get().group).toEqual(state);
    resetMarket();
    expect(marketStore.get().group).toBeNull();
  });
});

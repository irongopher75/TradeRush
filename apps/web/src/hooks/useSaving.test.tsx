import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortfolioSnapshot } from "@trade-rush/shared";
import { patchMarket, resetMarket } from "../store/marketStore";
import { useSaving } from "./useSaving";

const portfolio = (saving: Record<string, number>): PortfolioSnapshot => ({
  id: "me",
  cash: 1000,
  availableCash: 1000,
  holdings: {},
  availableHoldings: {},
  averageCost: {},
  debt: 0,
  saving,
  risk: {
    marginOn: false,
    ratio: null,
    loanLimit: 100000,
    borrowable: 0,
    shortLimit: 50000,
    shortAllowance: 0,
    buyRoom: {},
    inCall: false,
  },
});
const report = (saving: Record<string, number>) => act(() => patchMarket({ portfolio: portfolio(saving) }));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useSaving", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMarket();
  });
  afterEach(() => vi.useRealTimers());

  it("shows nothing for a save quicker than 400ms", async () => {
    const { result } = renderHook(useSaving);
    report({ nexo: 300 });
    await wait(200);
    report({});
    await wait(1000);
    expect(result.current).toEqual({});
  });

  it("shows a stock still saving after 400ms, counting whole seconds down, then 0 for delayed", async () => {
    const { result } = renderHook(useSaving);
    report({ nexo: 3000 });
    await wait(200);
    expect(result.current).toEqual({});

    await wait(400);
    expect(result.current).toEqual({ nexo: 3 });
    await wait(1400);
    expect(result.current).toEqual({ nexo: 1 });
    await wait(5000);
    expect(result.current).toEqual({ nexo: 0 });

    // A newer estimate keeps the time it started, so it stays shown.
    report({ nexo: 4000 });
    expect(result.current).toEqual({ nexo: 4 });
    report({});
    expect(result.current).toEqual({});
  });
});

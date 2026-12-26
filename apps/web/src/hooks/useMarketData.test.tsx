import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { Company, PortfolioSnapshot } from "@trade-rush/shared";
import { applyRecentTrades, applyTrade, patchMarket, resetMarket } from "../store/marketStore";
import { useOrderBook, usePrices } from "./useOrderBook";
import { usePortfolio } from "./usePortfolio";

const companies = [
  { id: "a", openingPrice: 100 },
  { id: "b", openingPrice: 50 },
] as Company[];
const portfolio = { id: "p", cash: 10, debt: 0, holdings: { a: 2, b: 1 } } as unknown as PortfolioSnapshot;
const trade = { id: "t1", stockId: "a", price: 120, quantity: 200, executedAt: 0 } as never;

beforeEach(resetMarket);

describe("useOrderBook and usePrices", () => {
  it("has no price until a company's trades arrive", () => {
    patchMarket({ companies });
    const { result } = renderHook(() => ({ a: useOrderBook("a"), prices: usePrices() }));
    expect(result.current.a).toEqual({ book: null, lastPrice: null });
    expect(result.current.prices).toEqual({});

    act(() => applyRecentTrades("b", []));
    expect(result.current.prices).toEqual({ b: 50 });
  });

  it("uses the opening price until a trade, then the latest trade", () => {
    patchMarket({ companies, trades: { a: [], b: [] } });
    const { result } = renderHook(() => ({ a: useOrderBook("a"), prices: usePrices() }));
    expect(result.current.a).toEqual({ book: null, lastPrice: 100 });
    expect(result.current.prices).toEqual({ a: 100, b: 50 });

    const book = { stockId: "a", bids: [], asks: [] };
    act(() => {
      patchMarket({ books: { a: book } });
      applyTrade(trade);
    });
    expect(result.current.a).toEqual({ book, lastPrice: 120 });
    expect(result.current.prices).toEqual({ a: 120, b: 50 });
  });
});

describe("usePortfolio", () => {
  it("has no value until the companies, their trades and the portfolio have arrived", () => {
    const { result } = renderHook(() => usePortfolio());
    expect(result.current).toEqual({
      portfolio: null,
      openOrders: null,
      marks: {},
      priced: false,
      value: null,
    });
    act(() => patchMarket({ portfolio }));
    expect(result.current.value).toBeNull();
    act(() => patchMarket({ portfolio: null, companies }));
    expect(result.current.value).toBeNull();
    act(() => patchMarket({ portfolio, openOrders: [] }));
    expect(result.current.value).toBeNull();
    act(() => applyRecentTrades("a", []));
    expect(result.current.value).toBeNull();
    act(() => applyRecentTrades("b", []));
    expect(result.current).toMatchObject({ priced: true, value: 260 });
    act(() => applyTrade(trade));
    expect(result.current.value).toBe(300);
  });
});

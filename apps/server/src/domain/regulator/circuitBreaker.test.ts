import { describe, expect, it } from "vitest";
import { BREAKER_WINDOW_MS } from "../../config/constants.js";
import { isBreach, openWindow, priceBand, recordTrades } from "./circuitBreaker.js";

const T0 = 1_000_000;
const at = (price: number, time = T0) => ({ price, at: time });

describe("isBreach", () => {
  it.each([
    [110, true],
    [109.99, false],
    [90, true],
    [90.01, false],
    [100, false],
  ])("from a reference of 100, %s breaches: %s", (price, breached) => {
    expect(isBreach(price, 100)).toBe(breached);
  });

  it("is exact in paise for a reference that is not round", () => {
    expect(isBreach(36.3, 33)).toBe(true);
    expect(isBreach(36.29, 33)).toBe(false);
    expect(isBreach(29.7, 33)).toBe(true);
    expect(isBreach(29.71, 33)).toBe(false);
  });
});

describe("recordTrades", () => {
  it("uses the anchor while the window has no trade", () => {
    expect(recordTrades(openWindow(100), [at(110)], T0).breached).toBe(true);
    expect(recordTrades(openWindow(100), [at(109.99)], T0).breached).toBe(false);
  });

  it("uses the oldest trade within 2 minutes as the reference", () => {
    let { window } = recordTrades(openWindow(100), [at(105, T0)], T0);
    ({ window } = recordTrades(window, [at(108, T0 + 60_000)], T0 + 60_000));

    expect(recordTrades(window, [at(115.49, T0 + 90_000)], T0 + 90_000).breached).toBe(false);
    expect(recordTrades(window, [at(115.5, T0 + 90_000)], T0 + 90_000).breached).toBe(true);
  });

  it("moves on to the next trade once the oldest leaves the window", () => {
    let { window } = recordTrades(openWindow(100), [at(100, T0)], T0);
    ({ window } = recordTrades(window, [at(104, T0 + 60_000)], T0 + 60_000));
    const now = T0 + BREAKER_WINDOW_MS;

    // 110 is 10% from 100 but under 10% from 104, now the oldest in the window.
    const result = recordTrades(window, [at(110, now)], now);

    expect(result.breached).toBe(false);
    expect(result.window.trades).toEqual([at(104, T0 + 60_000), at(110, now)]);
  });

  it("falls back to the last trade as the anchor once the window empties", () => {
    let { window } = recordTrades(openWindow(100), [at(105, T0), at(108, T0)], T0);
    const now = T0 + BREAKER_WINDOW_MS + 1;
    // 97.2 is 10% under 108 (the last trade) but under 10% from 100 or 105.
    const result = recordTrades(window, [at(97.2, now)], now);

    expect(result.breached).toBe(true);
    expect(result.window.anchor).toBe(108);
    ({ window } = recordTrades(window, [at(97.21, now)], now));
    expect(window.anchor).toBe(108);
  });

  it("never uses the opening price as the anchor once a trade has aged out", () => {
    const { window } = recordTrades(openWindow(100), [at(91, T0)], T0);
    const now = T0 + 5 * BREAKER_WINDOW_MS;

    // 100.1 is 10% above 91 and only 0.1% above the opening price.
    expect(recordTrades(window, [at(100.1, now)], now).breached).toBe(true);
  });

  it("reports a breach by the third of several trades in one call", () => {
    const result = recordTrades(openWindow(100), [at(105), at(110), at(115.5)], T0);

    expect(result.breached).toBe(true);
    expect(result.window.trades.map((t) => t.price)).toEqual([105, 110, 115.5]);
  });

  it("does not report a breach no trade in the call made", () => {
    expect(recordTrades(openWindow(100), [at(105), at(110), at(115.49)], T0).breached).toBe(false);
  });

  it("halts a flash rally of 100, 104, 108, 111 within 2 minutes", () => {
    let window = openWindow(100);
    const prices = [100, 104, 108, 111];
    const breaches = prices.map((price, i) => {
      const now = T0 + i * 30_000;
      const result = recordTrades(window, [at(price, now)], now);
      window = result.window;
      return result.breached;
    });

    expect(breaches).toEqual([false, false, false, true]);
  });

  it("leaves the window it was given unchanged", () => {
    const window = openWindow(100);
    recordTrades(window, [at(105)], T0);

    expect(window).toEqual({ trades: [], anchor: 100 });
  });

  it("an empty call reports nothing and keeps the reference", () => {
    const { window } = recordTrades(openWindow(100), [at(105, T0)], T0);
    const result = recordTrades(window, [], T0 + 1000);

    expect(result).toEqual({ window, breached: false });
  });
});

describe("openWindow", () => {
  it("after a halt resets the reference to the last price", () => {
    let { window } = recordTrades(openWindow(100), [at(100), at(111)], T0);
    window = openWindow(111);

    expect(window).toEqual({ trades: [], anchor: 111 });
    expect(recordTrades(window, [at(122.09, T0 + 1000)], T0 + 1000).breached).toBe(false);
    expect(recordTrades(window, [at(122.1, T0 + 1000)], T0 + 1000).breached).toBe(true);
  });
});

describe("priceBand", () => {
  it("is 10% either side of the last price while the window has no trade", () => {
    expect(priceBand(openWindow(100), T0)).toEqual({ min: 90, max: 110 });
  });

  it("is taken from the oldest trade within 2 minutes, and moves on as that trade ages", () => {
    let { window } = recordTrades(openWindow(100), [at(105, T0)], T0);
    ({ window } = recordTrades(window, [at(100, T0 + 60_000)], T0 + 60_000));

    expect(priceBand(window, T0 + 60_000)).toEqual({ min: 94.5, max: 115.5 });
    expect(priceBand(window, T0 + 120_000)).toEqual({ min: 90, max: 110 });
  });

  it("rounds outwards to whole paise, so a trade at either edge always trips the breaker", () => {
    for (const reference of [33.33, 0.07, 98.99, 412.37]) {
      const { min, max } = priceBand(openWindow(reference), T0);
      expect(isBreach(min, reference)).toBe(true);
      expect(isBreach(max, reference)).toBe(true);
      expect(isBreach(Math.round(max * 100 - 1) / 100, reference)).toBe(false);
      expect(isBreach(Math.round(min * 100 + 1) / 100, reference)).toBe(false);
    }
  });
});

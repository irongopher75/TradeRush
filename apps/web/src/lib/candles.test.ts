import { describe, expect, it } from "vitest";
import type { Trade } from "@trade-rush/shared";
import { CANDLE_MS, firstChange, movingAverage, toCandles, volumeBars, type Candle } from "./candles";

const START = Date.UTC(2026, 11, 12, 10, 0, 0);
let next = 0;
/** A trade `seconds` after the start. */
const trade = (seconds: number, price: number, quantity = 1): Trade => ({
  id: `t${next++}`,
  stockId: "nexo",
  buyOrderId: "b",
  sellOrderId: "s",
  price,
  quantity,
  executedAt: START + seconds * 1000,
});
const minute = (n: number) => (START + n * CANDLE_MS) / 1000;
/** One candle a minute, closing at each of `closes`. */
const series = (closes: number[]): Candle[] =>
  closes.map((close, n) => ({ time: minute(n), open: close, high: close, low: close, close, volume: 1 }));

describe("toCandles", () => {
  it("buckets trades into one-minute candles with open, high, low, close and volume", () => {
    const candles = toCandles([
      trade(0, 100, 5),
      trade(10, 104, 2),
      trade(20, 98, 1),
      trade(59, 101, 3),
      trade(60, 102, 4),
      trade(119, 99, 1),
    ]);

    expect(candles).toEqual([
      { time: minute(0), open: 100, high: 104, low: 98, close: 101, volume: 11 },
      { time: minute(1), open: 102, high: 102, low: 99, close: 99, volume: 5 },
    ]);
  });

  it("puts trades in time order whatever order they arrived in", () => {
    expect(toCandles([trade(30, 110), trade(5, 100)])).toEqual([
      { time: minute(0), open: 100, high: 110, low: 100, close: 110, volume: 2 },
    ]);
  });

  it("leaves out minutes with no trade instead of inventing flat candles", () => {
    expect(toCandles([trade(0, 100), trade(180, 90)]).map(({ time }) => time)).toEqual([
      minute(0),
      minute(3),
    ]);
  });

  it("makes no candles from no trades", () => {
    expect(toCandles([])).toEqual([]);
  });
});

describe("movingAverage", () => {
  const closes = Array.from({ length: 25 }, (_, n) => 100 + n);

  it("averages the last 10 closes, starting at the 10th candle", () => {
    const average = movingAverage(series(closes), 10);

    expect(average).toHaveLength(16);
    expect(average[0]).toEqual({ time: minute(9), value: 104.5 });
    expect(average.at(-1)).toEqual({ time: minute(24), value: 119.5 });
  });

  it("averages the last 20 closes, starting at the 20th candle", () => {
    const average = movingAverage(series(closes), 20);

    expect(average).toHaveLength(6);
    expect(average[0]).toEqual({ time: minute(19), value: 109.5 });
    expect(average.at(-1)).toEqual({ time: minute(24), value: 114.5 });
  });

  it("has no point at all while there are fewer candles than its period", () => {
    expect(movingAverage(series(closes.slice(0, 9)), 10)).toEqual([]);
    expect(movingAverage(series(closes.slice(0, 19)), 20)).toEqual([]);
    expect(movingAverage([], 10)).toEqual([]);
  });

  it("starts with exactly enough candles", () => {
    expect(movingAverage(series(closes.slice(0, 10)), 10)).toEqual([
      { time: minute(9), value: 104.5 },
    ]);
  });
});

describe("volumeBars", () => {
  it("gives each candle its volume and whether it closed at or above its open", () => {
    const candles: Candle[] = [
      { time: minute(0), open: 100, high: 105, low: 99, close: 104, volume: 7 },
      { time: minute(1), open: 104, high: 104, low: 96, close: 97, volume: 3 },
      { time: minute(2), open: 97, high: 97, low: 97, close: 97, volume: 1 },
    ];

    expect(volumeBars(candles)).toEqual([
      { time: minute(0), value: 7, up: true },
      { time: minute(1), value: 3, up: false },
      { time: minute(2), value: 1, up: true },
    ]);
  });
});

describe("firstChange", () => {
  const before = series([100, 101, 102]);

  it("is the last candle's index when only the last candle changed", () => {
    const after = [...before.slice(0, 2), { ...before[2]!, close: 99, low: 99 }];
    expect(firstChange(before, after)).toBe(2);
  });

  it("is the last old candle's index when a new candle is added", () => {
    expect(firstChange(before, series([100, 101, 102, 103]))).toBe(2);
  });

  it("is the first new candle when there were none before", () => {
    expect(firstChange([], series([100]))).toBe(0);
  });

  it("is null when an earlier candle changed, candles went away, or more than one was added", () => {
    expect(firstChange(before, series([90, 101, 102]))).toBeNull();
    expect(firstChange(before, series([100, 101]))).toBeNull();
    expect(firstChange(before, series([100, 101, 102, 103, 104]))).toBeNull();
  });

  it("is past the end when nothing changed", () => {
    expect(firstChange(before, series([100, 101, 102]))).toBe(3);
  });
});

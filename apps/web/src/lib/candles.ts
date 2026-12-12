import type { Trade } from "@trade-rush/shared";

/**
 * One candle a minute: the bots trade every few seconds, so nearly every minute has one, and the
 * time axis then reads in the app's one time format (09:05) with no two candles sharing a label.
 */
export const CANDLE_MS = 60_000;

/** `time` is the start of its minute in seconds, as the chart takes it. */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Point {
  time: number;
  value: number;
}

/** Minutes with no trade have no candle: nothing traded, so there is nothing to draw. */
export function toCandles(trades: Trade[]): Candle[] {
  const candles: Candle[] = [];
  for (const { executedAt, price, quantity } of [...trades].sort((a, b) => a.executedAt - b.executedAt)) {
    const time = (executedAt - (executedAt % CANDLE_MS)) / 1000;
    const last = candles.at(-1);
    if (last?.time === time) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
      last.volume += quantity;
    } else {
      candles.push({ time, open: price, high: price, low: price, close: price, volume: quantity });
    }
  }
  return candles;
}

/** The mean close of the last `period` candles, from the first candle that has that many. */
export function movingAverage(candles: Candle[], period: number): Point[] {
  const points: Point[] = [];
  let sum = 0;
  candles.forEach(({ time, close }, index) => {
    sum += close - (index >= period ? candles[index - period]!.close : 0);
    if (index >= period - 1) points.push({ time, value: sum / period });
  });
  return points;
}

/** Each candle's volume, and whether it closed at or above where it opened. */
export const volumeBars = (candles: Candle[]) =>
  candles.map(({ time, volume, close, open }) => ({ time, value: volume, up: close >= open }));

const same = (a: Candle, b: Candle) =>
  a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

/**
 * Where `next` first differs from `before`, when the only change is to the last candle or one new
 * candle after it: what a live trade does, so the chart need only update from there. Past the end
 * when nothing changed; null for any other change, which redraws the whole series.
 */
export function firstChange(before: Candle[], next: Candle[]): number | null {
  const added = next.length - before.length;
  if (added < 0 || added > 1) return null;
  const kept = Math.max(before.length - 1, 0);
  for (let index = 0; index < kept; index++) if (!same(before[index]!, next[index]!)) return null;
  if (before.length > 0 && before.at(-1)!.time !== next[before.length - 1]!.time) return null;
  if (added === 0 && before.length > 0 && same(before.at(-1)!, next.at(-1)!)) return next.length;
  return kept;
}

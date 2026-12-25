import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { firstChange, movingAverage, volumeBars, type Candle, type Point } from "../../lib/candles";
import { formatMoney, formatTime } from "../../lib/format";
import { prefersReducedMotion } from "../../lib/motion";

export const SHORT_PERIOD = 10;
export const LONG_PERIOD = 20;
/** The least time shown, so a young market's few candles are not a sliver at the left edge. */
export const MIN_MINUTES = 30;

/** Candles give up the foot of the plot to the volume bars while they show. */
const MARGINS_ALONE = { top: 0.1, bottom: 0.1 };
const MARGINS_OVER_VOLUME = { top: 0.1, bottom: 0.3 };
const VOLUME_MARGINS = { top: 0.75, bottom: 0 };

/** A token from tokens.css, as the page has it now. */
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const at = (time: number) => time as UTCTimestamp;
const clock = (time: Time) => formatTime((time as number) * 1000);

export interface DrawnChart {
  show(candles: Candle[]): void;
  setIndicators(on: boolean): void;
  setLive(live: boolean): void;
  remove(): void;
}

/** The candles, both averages and the volume, drawn into `container` in the design's colours. */
export function drawChart(container: HTMLElement): DrawnChart {
  const colour = {
    gain: token("--gain"),
    loss: token("--loss"),
    muted: token("--text-muted"),
    grid: token("--border-subtle"),
    control: token("--border-control"),
  };
  const still = prefersReducedMotion();
  const chart = createChart(container, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: "transparent" },
      textColor: colour.muted,
      fontFamily: token("--font-sans") || undefined,
      fontSize: parseFloat(token("--size-caption")) || undefined,
    },
    grid: { vertLines: { visible: false }, horzLines: { color: colour.grid } },
    rightPriceScale: { borderColor: colour.grid, scaleMargins: MARGINS_ALONE },
    timeScale: { borderColor: colour.grid, fixLeftEdge: true, tickMarkFormatter: clock },
    crosshair: {
      vertLine: { color: colour.control, labelBackgroundColor: colour.control },
      horzLine: { color: colour.control, labelBackgroundColor: colour.control },
    },
    localization: { priceFormatter: formatMoney, timeFormatter: clock },
    ...(still && { kineticScroll: { touch: false, mouse: false } }),
  });

  // A rise is hollow and a fall solid, so the direction never rests on colour alone.
  const paint = (up: string, down: string) => ({
    upColor: "transparent",
    borderUpColor: up,
    wickUpColor: up,
    downColor: down,
    borderDownColor: down,
    wickDownColor: down,
  });
  const candles = chart.addSeries(CandlestickSeries, paint(colour.gain, colour.loss));
  const quiet = { lastValueVisible: false, priceLineVisible: false, visible: false };
  const average = (name: string, lineStyle: LineStyle) =>
    chart.addSeries(LineSeries, {
      ...quiet,
      color: token(name),
      lineWidth: 2,
      lineStyle,
      crosshairMarkerVisible: false,
    });
  const short = average("--chart-average-short", LineStyle.Solid);
  const long = average("--chart-average-long", LineStyle.Dashed);
  const volume = chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "volume", priceFormat: { type: "volume" } });
  chart.priceScale("volume").applyOptions({ scaleMargins: VOLUME_MARGINS });

  let shown: Candle[] = [];
  let live = true;
  const bars = (from: Candle[]) =>
    volumeBars(from).map(({ time, value, up }) => ({
      time: at(time),
      value,
      color: live ? (up ? colour.gain : colour.loss) : colour.muted,
    }));
  const points = (from: Point[]) => from.map(({ time, value }) => ({ time: at(time), value }));

  return {
    show(next) {
      // Only when a candle is added, so a trade inside one minute never undoes a scroll or zoom.
      const grew = next.length !== shown.length;
      const holdWidth = () => {
        if (grew && next.length > 0 && next.length < MIN_MINUTES) {
          chart.timeScale().setVisibleLogicalRange({ from: -0.5, to: MIN_MINUTES - 0.5 });
        }
      };
      const from = firstChange(shown, next);
      const lines = {
        candles: next.map((candle) => ({ ...candle, time: at(candle.time) })),
        short: points(movingAverage(next, SHORT_PERIOD)),
        long: points(movingAverage(next, LONG_PERIOD)),
        volume: bars(next),
      };
      shown = next;
      if (from === null) {
        candles.setData(lines.candles);
        short.setData(lines.short);
        long.setData(lines.long);
        volume.setData(lines.volume);
        holdWidth();
        return;
      }
      if (from === next.length) return;
      // Only what a live trade changes: the last candle, or a new one, and the points at it.
      const since = next[from]!.time;
      const fresh = <T extends { time: UTCTimestamp }>(data: T[]) => data.filter(({ time }) => time >= since);
      fresh(lines.candles).forEach((point) => candles.update(point));
      fresh(lines.short).forEach((point) => short.update(point));
      fresh(lines.long).forEach((point) => long.update(point));
      fresh(lines.volume).forEach((point) => volume.update(point));
      holdWidth();
    },
    setIndicators(on) {
      for (const series of [short, long, volume]) series.applyOptions({ visible: on });
      candles.priceScale().applyOptions({ scaleMargins: on ? MARGINS_OVER_VOLUME : MARGINS_ALONE });
    },
    setLive(now) {
      live = now;
      candles.applyOptions(live ? paint(colour.gain, colour.loss) : paint(colour.muted, colour.muted));
      volume.setData(bars(shown));
    },
    remove: () => chart.remove(),
  };
}

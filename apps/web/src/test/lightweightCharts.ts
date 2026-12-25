/**
 * Stands in for `lightweight-charts`, which draws on a canvas jsdom does not have; `setup.ts` mocks
 * it for every test. Every chart and series made is kept in `charts`, with each call it was given.
 */
import { vi } from "vitest";

export const CandlestickSeries = "Candlestick";
export const LineSeries = "Line";
export const HistogramSeries = "Histogram";
export const ColorType = { Solid: "solid" };
export const LineStyle = { Solid: 0, Dotted: 1, Dashed: 2 };

export interface FakeSeries {
  type: string;
  options: Record<string, unknown>;
  setData: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  applyOptions: ReturnType<typeof vi.fn>;
  scale: { applyOptions: ReturnType<typeof vi.fn> };
}

export interface FakeChart {
  options: Record<string, unknown>;
  series: FakeSeries[];
  remove: ReturnType<typeof vi.fn>;
  setVisibleLogicalRange: ReturnType<typeof vi.fn>;
}

export const charts: FakeChart[] = [];

export function createChart(_container: HTMLElement, options: Record<string, unknown>) {
  const scale = () => ({ applyOptions: vi.fn() });
  const chart: FakeChart = {
    options,
    series: [],
    remove: vi.fn(),
    setVisibleLogicalRange: vi.fn(),
  };
  charts.push(chart);
  return {
    addSeries(type: string, seriesOptions: Record<string, unknown> = {}) {
      const series: FakeSeries = {
        type,
        options: seriesOptions,
        setData: vi.fn(),
        update: vi.fn(),
        applyOptions: vi.fn(),
        scale: scale(),
      };
      chart.series.push(series);
      return { ...series, priceScale: () => series.scale };
    },
    priceScale: scale,
    timeScale: () => ({
      applyOptions: vi.fn(),
      setVisibleLogicalRange: chart.setVisibleLogicalRange,
    }),
    remove: chart.remove,
  };
}

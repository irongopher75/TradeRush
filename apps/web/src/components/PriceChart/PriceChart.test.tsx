import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Company, Halt, Trade } from "@trade-rush/shared";
import { charts } from "../../test/lightweightCharts";
import { PriceChart } from "./PriceChart";

const company: Company = {
  id: "nexo",
  symbol: "NEXO",
  name: "Nexora",
  sector: "Technology",
  risk: "high",
  profile: "Builds cloud software for businesses.",
  openingPrice: 200,
};
const START = Date.UTC(2026, 11, 12, 10, 0, 0);
const trade = (minute: number, price: number, quantity = 1): Trade => ({
  id: `t${minute}-${price}`,
  stockId: "nexo",
  buyOrderId: "b",
  sellOrderId: "s",
  price,
  quantity,
  executedAt: START + minute * 60_000,
});
/** One trade a minute for `count` minutes. */
const minutes = (count: number) => Array.from({ length: count }, (_, n) => trade(n, 200 + n));
const halt: Halt = { stockId: "nexo", until: null, reason: "manual" };

const chart = () => charts.at(-1)!;
const seriesAt = (index: number) => () => chart().series[index]!;
/** In the order the chart adds them. */
const candles = seriesAt(0);
const short = seriesAt(1);
const long = seriesAt(2);
const volume = seriesAt(3);
const toggle = () => screen.getByRole("button", { name: "Averages and volume" });

/** Stand-ins for tokens.css, which jsdom does not load, each named for its role. */
const tokens = {
  "--gain": "gain",
  "--loss": "loss",
  "--text-muted": "muted",
  "--chart-average-short": "average-short",
  "--chart-average-long": "average-long",
};

beforeEach(() => {
  charts.length = 0;
  for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(name, value);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PriceChart", () => {
  it("says it is loading until the trades arrive", () => {
    render(<PriceChart company={company} trades={undefined} live halt={null} />);

    expect(screen.getByText("Loading", { selector: "[data-sr-only]" })).toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("aria-busy", "true");
  });

  it("is headed by the company, with its price, change since opening, sector and risk", () => {
    render(<PriceChart company={company} trades={[trade(0, 205)]} live halt={null} />);

    const card = screen.getByRole("region", { name: "Nexora" });
    expect(card).toHaveTextContent("₹205.00");
    expect(card).toHaveTextContent("+2.50%");
    expect(card).toHaveTextContent("Technology, high risk. Builds cloud software for businesses.");
  });

  it("keeps thirty minutes on screen while there are fewer candles than that", () => {
    const { rerender } = render(<PriceChart company={company} trades={minutes(2)} live halt={null} />);
    expect(chart().setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: -0.5, to: 29.5 });

    // Another trade inside the same minute leaves the view as the participant has it.
    chart().setVisibleLogicalRange.mockClear();
    rerender(<PriceChart company={company} trades={[...minutes(2), trade(1, 250)]} live halt={null} />);
    expect(chart().setVisibleLogicalRange).not.toHaveBeenCalled();
  });

  it("leaves the view alone once thirty minutes have traded", () => {
    render(<PriceChart company={company} trades={minutes(30)} live halt={null} />);

    expect(chart().setVisibleLogicalRange).not.toHaveBeenCalled();
  });

  it("says when the company has not traded yet", () => {
    render(<PriceChart company={company} trades={[]} live halt={null} />);

    expect(screen.getByText("No trades in Nexora yet. The chart starts with the first one.")).toBeInTheDocument();
  });

  it("draws one candle a minute from the trades, and describes the latest for a screen reader", () => {
    render(<PriceChart company={company} trades={[trade(0, 100, 2), trade(0, 104, 3), trade(1, 99)]} live halt={null} />);

    expect(candles().setData).toHaveBeenLastCalledWith([
      { time: START / 1000, open: 100, high: 104, low: 100, close: 104, volume: 5 },
      { time: START / 1000 + 60, open: 99, high: 99, low: 99, close: 99, volume: 1 },
    ]);
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Price of Nexora, one candle a minute: 2 candles, the latest closing at ₹99.00.",
    );
  });

  it("adds a live trade to the last candle without redrawing the rest", () => {
    const { rerender } = render(<PriceChart company={company} trades={minutes(3)} live halt={null} />);
    candles().setData.mockClear();

    rerender(<PriceChart company={company} trades={[...minutes(3), trade(2, 210)]} live halt={null} />);

    expect(candles().setData).not.toHaveBeenCalled();
    expect(candles().update).toHaveBeenLastCalledWith(
      expect.objectContaining({ time: START / 1000 + 120, close: 210, high: 210 }),
    );
  });

  it("starts with candles only: averages and volume hidden", () => {
    render(<PriceChart company={company} trades={minutes(25)} live halt={null} />);

    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    for (const series of [short(), long(), volume()]) expect(series.options).toMatchObject({ visible: false });
    expect(screen.queryByRole("list", { name: "Key" })).not.toBeInTheDocument();
  });

  it("shows and hides the averages and volume without touching the candles", async () => {
    render(<PriceChart company={company} trades={minutes(25)} live halt={null} />);
    const drawn = candles().setData.mock.calls.slice();

    await userEvent.click(toggle());

    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    for (const series of [short(), long(), volume()]) {
      expect(series.applyOptions).toHaveBeenLastCalledWith({ visible: true });
    }
    expect(screen.getByRole("list", { name: "Key" })).toBeInTheDocument();

    await userEvent.click(toggle());

    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    for (const series of [short(), long(), volume()]) {
      expect(series.applyOptions).toHaveBeenLastCalledWith({ visible: false });
    }
    expect(candles().setData.mock.calls).toEqual(drawn);
    expect(candles().update).not.toHaveBeenCalled();
    expect(charts).toHaveLength(1);
  });

  it("draws each average only from the candle that has enough before it", () => {
    render(<PriceChart company={company} trades={minutes(12)} live halt={null} />);

    expect(short().setData.mock.lastCall![0]).toHaveLength(3);
    expect(long().setData.mock.lastCall![0]).toEqual([]);
  });

  it("says which average is still waiting for enough minutes", async () => {
    render(<PriceChart company={company} trades={minutes(12)} live halt={null} />);
    await userEvent.click(toggle());

    expect(screen.getByText("20-minute average")).toBeInTheDocument();
    expect(screen.getByText("Appears after 20 minutes of trading.")).toBeInTheDocument();
    expect(screen.queryByText("Appears after 10 minutes of trading.")).not.toBeInTheDocument();
  });

  it("colours volume by the way its candle went", () => {
    render(<PriceChart company={company} trades={[trade(0, 100), trade(0, 90), trade(1, 95), trade(1, 99)]} live halt={null} />);

    const bars = volume().setData.mock.lastCall![0] as { color: string }[];
    expect(bars.map(({ color }) => color)).toEqual(["loss", "gain"]);
  });

  it("marks the chart as not live while offline, greying the candles", () => {
    const { rerender } = render(<PriceChart company={company} trades={minutes(3)} live halt={null} />);
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();

    rerender(<PriceChart company={company} trades={minutes(3)} live={false} halt={null} />);

    expect(screen.getByText("Not live")).toBeInTheDocument();
    expect(candles().applyOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ borderUpColor: "muted", downColor: "muted" }),
    );
  });

  it("marks a halted company in the warning colour", () => {
    render(<PriceChart company={company} trades={minutes(3)} live halt={halt} />);

    expect(screen.getByText("Halted")).toBeInTheDocument();
    expect(screen.getByRole("img").closest("[data-halted]")).toHaveAttribute("data-halted", "true");
  });

  it("takes its colours from the design tokens", () => {
    render(<PriceChart company={company} trades={minutes(3)} live halt={null} />);

    expect(candles().options).toMatchObject({ upColor: "transparent", borderUpColor: "gain", downColor: "loss" });
    expect(short().options).toMatchObject({ color: "average-short" });
    expect(long().options).toMatchObject({ color: "average-long" });
  });

  it("removes the chart when it goes", () => {
    const { unmount } = render(<PriceChart company={company} trades={minutes(3)} live halt={null} />);

    unmount();

    expect(chart().remove).toHaveBeenCalledOnce();
  });

  it("turns off momentum scrolling when motion is reduced", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query }));
    render(<PriceChart company={company} trades={minutes(3)} live halt={null} />);

    expect(chart().options).toMatchObject({ kineticScroll: { touch: false, mouse: false } });
  });
});

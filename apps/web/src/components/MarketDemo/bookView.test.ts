import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoMarket, type DemoSnapshot } from "../../lib/demoMarket";
import { BookView } from "./bookView";

const COLORS = { buy: "#111111", sell: "#eeeeee", yours: "#ffcc00" };
const WIDTH = 1380;

/** Stands in for the drawing surface: it keeps the colour of every block of the last picture. */
function fakeContext() {
  let blocks: string[] = [];
  const context = {
    fillStyle: "",
    font: "",
    globalAlpha: 1,
    clearRect: () => (blocks = []),
    fill: () => blocks.push(context.fillStyle),
    fillText: vi.fn(),
  } as Record<string, unknown> & { fillStyle: string; fillText: ReturnType<typeof vi.fn> };
  for (const method of ["setTransform", "beginPath", "roundRect", "stroke", "fillRect"]) {
    context[method] = vi.fn();
  }
  return { context, count: (color: string) => blocks.filter((each) => each === color).length };
}

let canvas: HTMLCanvasElement;
let label: HTMLElement;
let drawing: ReturnType<typeof fakeContext>;
let market: DemoMarket;
let view: BookView;
let now: DemoSnapshot;
const picked = vi.fn();

const waiting = (side: "buy" | "sell") =>
  now.levels
    .filter((level) => level.side === side)
    .flatMap(({ orders }) => orders)
    .filter(({ mine }) => !mine).length;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  canvas = document.body.appendChild(document.createElement("canvas"));
  label = document.body.appendChild(document.createElement("div"));
  Object.defineProperties(canvas, { clientWidth: { value: WIDTH }, clientHeight: { value: 400 } });
  canvas.style.setProperty("--board-buyers", COLORS.buy);
  canvas.style.setProperty("--board-sellers", COLORS.sell);
  canvas.style.setProperty("--board-yours", COLORS.yours);
  drawing = fakeContext();
  canvas.getContext = (() => drawing.context) as unknown as HTMLCanvasElement["getContext"];

  picked.mockReset();
  view = new BookView(canvas, label, picked);
  market = new DemoMarket();
  market.start(
    (snapshot, change) => {
      now = snapshot;
      view.update(snapshot, change);
    },
    () => false,
  );
  vi.advanceTimersByTime(100);
});

afterEach(() => {
  market.stop();
  view.destroy();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("BookView", () => {
  it("draws one block for every share waiting and every share of yours", () => {
    expect(drawing.count(COLORS.buy)).toBe(waiting("buy"));
    expect(drawing.count(COLORS.sell)).toBe(waiting("sell"));
    expect(drawing.count(COLORS.yours)).toBe(20);
  });

  it("follows a purchase: what you bought joins your row", () => {
    market.order("buy");
    vi.advanceTimersByTime(1000);
    expect(drawing.count(COLORS.yours)).toBe(25);
    expect(drawing.count(COLORS.sell)).toBe(waiting("sell"));
    expect(drawing.count(COLORS.buy)).toBe(waiting("buy"));
  });

  it("moves a share you offer out of your row and into the queue", () => {
    market.limitOrder(13);
    vi.advanceTimersByTime(1000);
    expect(now.freeShares).toBe(19);
    expect(drawing.count(COLORS.yours)).toBe(20);
  });

  it("starts over with a new book", () => {
    market.order("buy");
    market.choose(3);
    vi.advanceTimersByTime(1000);
    expect(drawing.count(COLORS.buy)).toBe(waiting("buy"));
    expect(drawing.count(COLORS.yours)).toBe(20);
  });

  it("says where trading halts", () => {
    const written = drawing.context.fillText.mock.calls.map(([text]) => text);
    expect(written).toContain("Halts at ₹180");
    expect(written).toContain("Halts at ₹220");
  });

  it("reports the price that was pressed", () => {
    canvas.dispatchEvent(new MouseEvent("click", { clientX: 5 }));
    canvas.dispatchEvent(new MouseEvent("click", { clientX: WIDTH - 5 }));
    expect(picked.mock.calls).toEqual([[0], [22]]);
  });

  it("puts the price over the gap between buyers and sellers", () => {
    expect(label.style.transform).toMatch(/^translate\(69\d/);
  });
});

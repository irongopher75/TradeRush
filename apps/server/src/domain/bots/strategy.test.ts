import type { Order, OrderSide } from "@trade-rush/shared";
import { describe, expect, it } from "vitest";
import { BOT_ORDER_SHARE, BOT_QUIET_MS } from "../../config/constants.js";
import { decide, orderSize, quotePrices, type BotKind, type BotView, type StockView } from "./strategy.js";

/** Deterministic seeded generator, so every run of a test sees the same sequence. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOW = 1_000_000;

function stock(overrides: Partial<StockView> = {}): StockView {
  return { stockId: "A", lastPrice: 100, priceAgo: 100, lastTradeAt: NOW, halted: false, ...overrides };
}

function view(kind: BotKind, overrides: Partial<BotView> = {}): BotView {
  return {
    kind,
    now: NOW,
    freeCash: 1_000_000,
    freeHoldings: { A: 1_000, B: 1_000 },
    capital: 1_000_000,
    stocks: [stock()],
    ownOrders: [],
    lastProbe: {},
    ...overrides,
  };
}

function resting(stockId: string, side: OrderSide, price: number): Order {
  return { id: `${side}-${price}`, entityId: "bot", stockId, side, type: "limit", price, quantity: 5, filledQuantity: 0, status: "open", createdAt: 0 };
}

const quiet = { lastTradeAt: NOW - BOT_QUIET_MS };

describe("quotePrices", () => {
  it("sits 0.5% either side of the last price, in whole paise", () => {
    expect(quotePrices(100)).toEqual({ bid: 99.5, ask: 100.5 });
    expect(quotePrices(123.45)).toEqual({ bid: 122.83, ask: 124.07 });
  });
});

describe("orderSize", () => {
  it("stays at or below 0.5% of capital when that buys at least one share", () => {
    const random = mulberry32(1);
    for (let i = 0; i < 1_000; i++) {
      const size = orderSize(1_000_000, 37.21, random);
      expect(size).toBeGreaterThanOrEqual(1);
      expect(size * 37.21).toBeLessThanOrEqual(BOT_ORDER_SHARE * 1_000_000);
    }
    expect(orderSize(1_000_000, 100, () => 0.999999)).toBe(49);
    expect(orderSize(1_000_000, 100, () => 0)).toBe(25);
  });

  it("is 1 when 0.5% of capital is less than one share", () => {
    expect(orderSize(1_000, 100, () => 0.99)).toBe(1);
    expect(orderSize(1_000, 100, () => 0)).toBe(1);
  });
});

describe("decide", () => {
  it("does nothing on a flat, recently traded market", () => {
    for (const kind of ["momentum", "contrarian"] as const) {
      expect(decide(view(kind), mulberry32(2))).toBeNull();
    }
  });

  it.each([
    ["momentum", 101, "buy"],
    ["momentum", 99, "sell"],
    ["contrarian", 101, "sell"],
    ["contrarian", 99, "buy"],
  ] as const)("%s at a 1.00%% move to %d %ss at its quote bound", (kind, last, side) => {
    const action = decide(view(kind, { stocks: [stock({ lastPrice: last })] }), mulberry32(3));
    const { bid, ask } = quotePrices(last);
    expect(action).toMatchObject({ kind: "order", stockId: "A", side, price: side === "buy" ? ask : bid });
  });

  it.each(["momentum", "contrarian"] as const)("%s ignores a 0.99%% move either way", (kind) => {
    expect(decide(view(kind, { stocks: [stock({ lastPrice: 100.99 })] }), mulberry32(4))).toBeNull();
    expect(decide(view(kind, { stocks: [stock({ lastPrice: 99.01 })] }), mulberry32(4))).toBeNull();
  });

  it("needs a price from a minute ago to see a signal", () => {
    expect(decide(view("momentum", { stocks: [stock({ lastPrice: 120, priceAgo: null })] }), mulberry32(5))).toBeNull();
  });

  it("never chooses a halted stock, even with a signal or a quiet book", () => {
    const stocks = [
      stock({ stockId: "A", lastPrice: 120, halted: true }),
      stock({ stockId: "B", halted: true, ...quiet }),
    ];
    for (const kind of ["momentum", "contrarian"] as const) {
      for (let seed = 0; seed < 50; seed++) expect(decide(view(kind, { stocks }), mulberry32(seed))).toBeNull();
    }
  });

  it("Contrarian quotes a quiet stock at exactly quotePrices", () => {
    const action = decide(view("contrarian", { stocks: [stock(quiet)] }), mulberry32(6));
    expect(action).toMatchObject({ kind: "quote", stockId: "A", ...quotePrices(100) });
  });

  it("Contrarian does not requote while its quote rests, but does once the price moved", () => {
    const { bid, ask } = quotePrices(100);
    const ownOrders = [resting("A", "buy", bid), resting("A", "sell", ask)];
    expect(decide(view("contrarian", { stocks: [stock(quiet)], ownOrders }), mulberry32(7))).toBeNull();
    const moved = stock({ ...quiet, lastPrice: 100.5, priceAgo: 100 });
    expect(decide(view("contrarian", { stocks: [moved], ownOrders }), mulberry32(7))).toMatchObject({ kind: "quote" });
  });

  it("Momentum probes alternate buy, sell, buy across calls given lastProbe", () => {
    const lastProbe: Record<string, OrderSide> = {};
    const sides: OrderSide[] = [];
    for (let i = 0; i < 3; i++) {
      const action = decide(view("momentum", { stocks: [stock(quiet)], lastProbe: { ...lastProbe } }), mulberry32(8));
      if (action?.kind !== "order") throw new Error("expected a probe order");
      sides.push(action.side);
      lastProbe[action.stockId] = action.side;
    }
    expect(sides).toEqual(["buy", "sell", "buy"]);
  });

  it("Momentum does not probe a stock where it already rests an order", () => {
    const ownOrders = [resting("A", "buy", 100.5)];
    expect(decide(view("momentum", { stocks: [stock(quiet)], ownOrders }), mulberry32(9))).toBeNull();
  });

  it("Momentum's probe buy crosses Contrarian's ask", () => {
    const stocks = [stock({ ...quiet, lastPrice: 87.65, priceAgo: 87.65 })];
    const probe = decide(view("momentum", { stocks }), mulberry32(10));
    const quote = decide(view("contrarian", { stocks }), mulberry32(10));
    if (probe?.kind !== "order" || quote?.kind !== "quote") throw new Error("expected a probe and a quote");
    expect(probe.side).toBe("buy");
    expect(probe.price).toBe(quote.ask);
  });

  it("never sells more than it freely holds: with none held a sell signal does nothing (no short)", () => {
    const stocks = [stock({ lastPrice: 99 })];
    expect(decide(view("momentum", { stocks, freeHoldings: {} }), mulberry32(11))).toBeNull();
    expect(decide(view("momentum", { stocks, freeHoldings: { A: 0 } }), mulberry32(11))).toBeNull();
    for (let seed = 0; seed < 50; seed++) {
      const action = decide(view("momentum", { stocks, freeHoldings: { A: 3 } }), mulberry32(seed));
      expect(action).toMatchObject({ kind: "order", side: "sell" });
      expect(action?.quantity).toBeLessThanOrEqual(3);
    }
  });

  it("never buys more than its free cash pays for", () => {
    const stocks = [stock({ lastPrice: 101 })];
    const ask = quotePrices(101).ask;
    expect(decide(view("momentum", { stocks, freeCash: ask - 0.01 }), mulberry32(12))).toBeNull();
    for (let seed = 0; seed < 50; seed++) {
      const action = decide(view("momentum", { stocks, freeCash: ask * 2 + 0.01 }), mulberry32(seed));
      expect(action).toMatchObject({ kind: "order", side: "buy" });
      expect(action?.quantity).toBeLessThanOrEqual(2);
    }
  });

  it("10,000 random views never give a negative or fractional quantity or a price off whole paise", () => {
    const random = mulberry32(13);
    const paise = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
    for (let i = 0; i < 10_000; i++) {
      const stocks = ["A", "B", "C"].map((stockId) => {
        const lastPrice = Math.round((1 + random() * 999) * 100) / 100;
        return stock({
          stockId,
          lastPrice,
          priceAgo: random() < 0.2 ? null : Math.round(lastPrice * (0.97 + random() * 0.06) * 100) / 100,
          lastTradeAt: NOW - Math.floor(random() * 2 * BOT_QUIET_MS),
          halted: random() < 0.2,
        });
      });
      const action = decide(
        view(random() < 0.5 ? "momentum" : "contrarian", {
          stocks,
          freeCash: Math.round(random() * 50_000 * 100) / 100,
          freeHoldings: { A: Math.floor(random() * 30), B: Math.floor(random() * 30), C: 0 },
          capital: Math.round(random() * 2_000_000),
        }),
        random,
      );
      if (!action) continue;
      expect(Number.isInteger(action.quantity) && action.quantity > 0).toBe(true);
      if (action.kind === "order") expect(paise(action.price)).toBe(true);
      else expect(paise(action.bid) && paise(action.ask)).toBe(true);
    }
  });

  it("reads no clock: the same view and seed give the same action", () => {
    const v = view("contrarian", { stocks: [stock({ stockId: "A", lastPrice: 105 }), stock({ stockId: "B", ...quiet })] });
    const first = decide(v, mulberry32(14));
    for (let i = 0; i < 20; i++) expect(decide(v, mulberry32(14))).toEqual(first);
  });
});

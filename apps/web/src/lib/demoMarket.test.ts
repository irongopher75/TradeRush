import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoMarket, type DemoChange, type DemoSnapshot } from "./demoMarket";

let market: DemoMarket;
let now: DemoSnapshot;
let changes: DemoChange[];
let watched: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  market = new DemoMarket();
  changes = [];
  watched = false;
  market.start(
    (snapshot, change) => {
      now = snapshot;
      changes.push(change);
    },
    () => watched,
  );
});

afterEach(() => {
  market.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const queue = (price: number) => now.levels.find((level) => level.price === price)!;
const last = () => now.log[0]!.text;

describe("DemoMarket", () => {
  it("opens on the real companies and the real starting account", () => {
    expect(now.companies.map(({ name, price }) => [name, price])).toEqual([
      ["Nexora", 200],
      ["Apex", 180],
      ["Solstice", 150],
      ["Medivanta", 220],
      ["Volt", 160],
      ["Crest", 90],
    ]);
    expect(now.companies[0]!.about).toBe("Technology, high risk");
    expect(now).toMatchObject({ cash: 80_000, shares: 20, freeShares: 20, netValue: 100_000 });
    expect(changes).toEqual([{ fills: [], opening: true }]);
  });

  it("has buyers below the price, sellers above it and a halt 10% away on either side", () => {
    expect(now.levels.map(({ side }) => side)).toEqual([
      ...Array<string>(11).fill("buy"),
      null,
      ...Array<string>(11).fill("sell"),
    ]);
    expect(now.levels[now.haltLow]!.price).toBe(180);
    expect(now.levels[now.haltHigh]!.price).toBe(220);
    expect(
      now.levels.every(({ side, orders }) => (side ? orders.length > 0 : !orders.length)),
    ).toBe(true);
  });

  it("buys from the cheapest seller first, the one who has waited longest first", () => {
    const cheapest = queue(202).orders.map(({ id }) => id);
    const next = queue(204).orders.map(({ id }) => id);
    market.order("buy");

    const taken = changes.at(-1)!.fills;
    expect(taken.map(({ id }) => id)).toEqual([...cheapest, ...next].slice(0, 5));
    expect(taken.every(({ by, resting }) => by === "you" && resting === "sell")).toBe(true);
    expect(now.price).toBe(204);
    expect(now.shares).toBe(25);
    expect(now.cash).toBe(80_000 - cheapest.length * 202 - (5 - cheapest.length) * 204);
    expect(last()).toBe("You bought 5. Nexora went from ₹200 to ₹204.");
  });

  it("does not make a buyer richer for having moved the price, as in the real game", () => {
    market.order("buy");
    expect(now.netValue).toBeLessThan(100_010);
    expect(now.netValue).toBeGreaterThan(99_950);
  });

  it("brings in the two bots after a price moves", () => {
    market.order("buy");
    vi.advanceTimersByTime(1300);
    expect(last()).toMatch(/^The momentum bot saw the move and bought 2 at ₹\d+\.$/);
    vi.advanceTimersByTime(1600);
    expect(last()).toMatch(/^The contrarian bot took the other side and sold 3 at ₹\d+\.$/);
  });

  it("puts a limit order at the back of its queue and fills it when its turn comes", () => {
    const ahead = queue(198).orders.length;
    market.limitOrder(now.levels.indexOf(queue(198)));
    expect(last()).toBe(`Your order to buy 1 at ₹198 is waiting, with ${ahead} ahead of it.`);
    expect(queue(198).orders.at(-1)!.mine).toBe(true);
    expect(now.shares).toBe(20);

    // The bots sell into the queue until it is your turn.
    vi.mocked(Math.random).mockReturnValue(0.999);
    watched = true;
    for (let i = 0; i < 40 && now.shares === 20; i++) vi.advanceTimersByTime(8000);
    expect(now.shares).toBe(21);
    expect(now.log.map(({ text }) => text)).toContain("Your limit order filled at ₹198.");
  });

  it("offers a share of yours at a higher price without letting you sell it twice", () => {
    market.limitOrder(13);
    expect(now).toMatchObject({ shares: 20, freeShares: 19 });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(5000);
      market.order("sell");
    }
    expect(now.freeShares).toBe(0);
    vi.advanceTimersByTime(5000);
    market.order("sell");
    expect(last()).toBe("You have none left to sell. Short selling opens in Session 3.");
  });

  it("takes a limit order straight after a trade that moved the price", () => {
    market.order("buy");
    market.limitOrder();
    expect(last()).toMatch(/^Your order to buy 1 at ₹200 is waiting/);
  });

  it("ignores a limit order at the last price or off the edge", () => {
    const seen = changes.length;
    market.limitOrder(11);
    market.limitOrder(-1);
    market.limitOrder(23);
    expect(changes).toHaveLength(seen);
  });

  it("refuses a sixth order in 2 seconds and takes one again afterwards", () => {
    for (let i = 0; i < 5; i++) market.limitOrder(9);
    const waiting = queue(196).orders.length;
    market.limitOrder(9);
    expect(last()).toBe("Refused. A team can send 5 orders in 2 seconds and no more.");
    expect(queue(196).orders).toHaveLength(waiting);

    vi.advanceTimersByTime(2000);
    market.limitOrder(9);
    expect(last()).toMatch(/^Your order to buy 1/);
  });

  it("refuses to buy with money you do not have", () => {
    for (let i = 0; i < 120 && !last().startsWith("Not enough"); i++) {
      vi.advanceTimersByTime(5000);
      if (now.halted) market.reopen();
      market.order("buy");
      market.order("buy");
      market.choose((now.company + 1) % 6);
    }
    expect(now.cash).toBeGreaterThanOrEqual(0);
  });

  it("stops a company that moves 10%, until it is reopened with a fresh account", () => {
    for (let i = 0; i < 200 && !now.halted; i++) {
      vi.advanceTimersByTime(500);
      market.order("buy");
    }
    expect(now.halted).toBe(true);
    expect(now.price).toBe(220);
    expect(last()).toBe(
      "Halted at ₹220. A 10% move within 2 minutes stops trading in that stock for 60 seconds.",
    );

    const seen = changes.length;
    market.order("buy");
    market.limitOrder(3);
    vi.advanceTimersByTime(10_000);
    expect(changes).toHaveLength(seen);

    market.reopen();
    expect(now).toMatchObject({ halted: false, price: 200, cash: 80_000, shares: 20 });
    expect(changes.at(-1)!.opening).toBe(true);
  });

  it("keeps each company's price and shares while you look at another", () => {
    market.order("buy");
    market.choose(1);
    expect(now).toMatchObject({ company: 1, price: 180, shares: 20 });
    expect(last()).toBe("Apex is open at ₹180.");
    market.choose(0);
    expect(now).toMatchObject({ company: 0, price: 204, shares: 25 });
  });

  it("has a bot trade in a quiet book, only while it is being watched", () => {
    vi.advanceTimersByTime(20_000);
    expect(changes).toHaveLength(1);
    watched = true;
    vi.advanceTimersByTime(1000);
    expect(last()).toMatch(/^The stock went quiet, so a bot bought 1 at ₹202\.$/);
    // Nobody asked for this, so it is not read out.
    expect(now.unasked).toBe(true);
    market.order("buy");
    expect(now.unasked).toBe(false);
  });

  it("trades nothing by itself for someone who asked for less motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    watched = true;
    vi.advanceTimersByTime(60_000);
    expect(changes).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("does nothing more once stopped", () => {
    watched = true;
    market.order("buy");
    const seen = changes.length;
    market.stop();
    vi.advanceTimersByTime(60_000);
    expect(changes).toHaveLength(seen);
  });
});

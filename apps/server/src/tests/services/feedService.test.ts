import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { FEED_RECENT_LIMIT, type Company, type FeedItem } from "@trade-rush/shared";
import type { Write } from "../../db/repositories/saveWrite.js";
import { FeedRejected } from "../../domain/market/news.js";
import type { Order } from "../../domain/engine/types.js";
import { EntityService } from "../../services/entityService.js";
import { FeedService } from "../../services/feedService.js";
import { OrderService } from "../../services/orderService.js";
import { WriteQueue } from "../../services/writeQueue.js";

// A live OrderService with empty books and no database behind it.
vi.mock("../../db/repositories/orderRepo.js", () => ({ findResting: async () => [] }));
vi.mock("../../db/repositories/tradeRepo.js", () => ({ findRecent: async () => [] }));

const company = (id: string, openingPrice = 100): Company => ({
  id, symbol: id.toUpperCase(), name: `Company ${id}`, sector: "Test", risk: "low", profile: "Test", openingPrice,
});

/** A write queue that records what is pushed and saves nothing. */
function recorder() {
  const pushed: { entry: Write; keys: string[] }[] = [];
  const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
  vi.spyOn(writes, "push").mockImplementation((entry, keys = []) => void pushed.push({ entry, keys }));
  return { writes, pushed };
}

function setup(writes: WriteQueue<Write> = recorder().writes, isTradingOpen = () => true) {
  const entities = new EntityService();
  const orders = new OrderService(entities, () => true, writes);
  const feed = new FeedService({
    writes,
    entities,
    companies: [company("s1"), company("s2")],
    lastPrice: (stockId) => orders.recentTrades(stockId).at(-1)?.price,
    isTradingOpen,
    resting: () => orders.resting(),
  });
  return { entities, orders, feed };
}

const post = (requestId: string = randomUUID(), extra: object = {}) => ({ requestId, headline: "Headline", ...extra });

describe("FeedService posts", () => {
  it("assigns an id and a time, saves one feed write with no keys, and reports it fresh", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    const { item, fresh } = feed.post("news", post("r1", { stockId: "s1", body: " Body " }));
    vi.restoreAllMocks();

    expect(fresh).toBe(true);
    expect(item).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      type: "news",
      stockId: "s1",
      headline: "Headline",
      body: "Body",
      postedAt: 1_700_000_000_000,
    });
    expect(pushed).toEqual([{ entry: { feed: { item, credits: [], answer: { requestId: "r1" } } }, keys: [] }]);
    expect(feed.recent()).toEqual([item]);
  });

  it("announces a market notice as one feed write with no request id, kept with the other items", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);

    const item = feed.announce("Trading in Company s1 (S1) has resumed.", "s1");
    const all = feed.announce("Trading in all companies has resumed.");

    expect(item).toEqual({ id: expect.any(String), type: "market", stockId: "s1", headline: "Trading in Company s1 (S1) has resumed.", postedAt: expect.any(Number) });
    expect("stockId" in all).toBe(false);
    expect(pushed).toEqual([
      { entry: { feed: { item, credits: [] } }, keys: [] },
      { entry: { feed: { item: all, credits: [] } }, keys: [] },
    ]);
    expect(feed.recent()).toEqual([item, all]);
  });

  it("answers a repeated request id with the first item, and does nothing again", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);

    const first = feed.post("news", post("same"));
    const again = feed.post("news", { requestId: "same", headline: "Something else" });

    expect(again).toEqual({ item: first.item, fresh: false });
    expect(pushed).toHaveLength(1);
    expect(feed.recent()).toEqual([first.item]);
  });

  it("remembers the latest 200 request ids, forgetting the oldest first", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);
    for (let n = 0; n <= 200; n += 1) feed.post("news", post(`r${n}`));

    expect(feed.post("news", post("r1")).fresh).toBe(false);
    expect(feed.post("news", post("r200")).fresh).toBe(false);
    expect(feed.post("news", post("r0")).fresh).toBe(true);
    expect(pushed).toHaveLength(202);
  });

  it("keeps the latest 50 items, oldest first", () => {
    const { feed } = setup();
    const items = Array.from({ length: FEED_RECENT_LIMIT + 3 }, () => feed.post("news", post()).item);

    expect(feed.recent()).toEqual(items.slice(-FEED_RECENT_LIMIT));
  });

  it("starts from the saved items it is loaded with", () => {
    const { feed } = setup();
    const saved: FeedItem[] = Array.from({ length: FEED_RECENT_LIMIT + 1 }, (_, n) => ({
      id: `id${n}`, type: "news", headline: `h${n}`, postedAt: n,
    }));
    feed.load(saved.map((item) => ({ item })));
    const next = feed.post("rumour", post()).item;

    expect(feed.recent()).toEqual([...saved.slice(2), next]);
  });

  it("saves a rumour the same way, with its own type", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);

    const { item } = feed.post("rumour", post("r2"));

    expect(item.type).toBe("rumour");
    expect(pushed).toEqual([{ entry: { feed: { item, credits: [], answer: { requestId: "r2" } } }, keys: [] }]);
  });

  it("refuses a bad post and changes nothing", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);

    expect(() => feed.post("news", post("r", { stockId: "nope" }))).toThrow(FeedRejected);
    expect(() => feed.post("news", { requestId: "r", headline: "" })).toThrow(FeedRejected);
    expect(pushed).toEqual([]);
    expect(feed.recent()).toEqual([]);
    // A refused request is not remembered: once fixed, the same id posts.
    expect(feed.post("news", post("r")).fresh).toBe(true);
  });

  it("leaves every book, trade, portfolio and price as it was when a rumour is posted", async () => {
    const { entities, orders, feed } = setup();
    for (const stockId of ["s1", "s2"]) await orders.rehydrate(stockId);
    entities.hydrate({ id: "a", cash: 10_000, debt: 0, holdings: {}, averageCost: {} });
    entities.hydrate({ id: "b", cash: 1000, debt: 0, holdings: { s1: 10 }, averageCost: { s1: 100 } });
    const order = (entityId: string, side: Order["side"], quantity: number, price: number): Order => ({
      id: randomUUID(), entityId, stockId: "s1", side, type: "limit", price, quantity,
      filledQuantity: 0, status: "open", createdAt: Date.now(),
    });
    await orders.submitOrder(order("b", "sell", 3, 110));
    await orders.submitOrder(order("a", "buy", 2, 110));
    await orders.submitOrder(order("a", "buy", 1, 90));
    const state = () => ({
      books: ["s1", "s2"].map((id) => orders.snapshot(id)),
      resting: ["s1", "s2"].map((id) => orders.getBook(id)),
      trades: ["s1", "s2"].map((id) => orders.recentTrades(id)),
      portfolios: ["a", "b"].map((id) => orders.portfolio(id)),
    });
    const before = structuredClone(state());

    feed.post("rumour", post(undefined, { stockId: "s1", headline: "Nexora is about to be bought out" }));

    expect(state()).toEqual(before);
    expect(before.trades[0]).toHaveLength(1);
  });
});

describe("FeedService dividends", () => {
  /** Two holders of s1 (one offering shares for sale), one of s2 only, books open. */
  async function market(writes?: WriteQueue<Write>, isTradingOpen?: () => boolean) {
    const made = setup(writes, isTradingOpen);
    for (const stockId of ["s1", "s2"]) await made.orders.rehydrate(stockId);
    made.entities.hydrate({ id: "a", cash: 1000, debt: 50, holdings: { s1: 20, s2: 3 }, averageCost: { s1: 100, s2: 90 } });
    made.entities.hydrate({ id: "b", cash: 500.55, debt: 0, holdings: { s1: 10 }, averageCost: { s1: 95 } });
    made.entities.hydrate({ id: "c", cash: 300, debt: 0, holdings: { s2: 4, s1: 0 }, averageCost: { s2: 90 } });
    await made.orders.submitOrder(limit("b", "sell", 5, 120));
    return made;
  }

  const limit = (entityId: string, side: Order["side"], quantity: number, price: number): Order => ({
    id: randomUUID(), entityId, stockId: "s1", side, type: "limit", price, quantity,
    filledQuantity: 0, status: "open", createdAt: Date.now(),
  });
  const pay = (perShare: number, extra: object = {}) => ({ requestId: randomUUID(), stockId: "s1", perShare, ...extra });
  const cash = (entities: EntityService) => ["a", "b", "c"].map((id) => entities.get(id).cash);

  it("credits every holder in one step, on every share held, and queues one write with them", async () => {
    const { writes, pushed } = recorder();
    const { entities, feed } = await market(writes);
    const commit = vi.spyOn(entities, "commit");
    pushed.length = 0;

    const result = feed.dividend(pay(0.1));

    expect(commit).toHaveBeenCalledTimes(1);
    expect(cash(entities)).toEqual([1002, 501.55, 300]);
    expect(entities.get("a")).toMatchObject({ debt: 50, holdings: { s1: 20, s2: 3 } });
    expect(result).toEqual({
      item: {
        id: expect.any(String),
        type: "dividend",
        stockId: "s1",
        headline: "Company s1 pays a dividend of ₹0.10 per share",
        perShare: 0.1,
        postedAt: expect.any(Number),
      },
      credits: [{ entityId: "a", amount: 2 }, { entityId: "b", amount: 1 }],
      preview: { holders: 2, shares: 30, total: 3, shorts: 0, charged: 0 },
      fresh: true,
    });
    expect(pushed).toEqual([{
      entry: {
        feed: {
          item: result.item,
          credits: [entities.get("a"), entities.get("b")],
          answer: { requestId: expect.any(String), credits: result.credits, preview: result.preview },
        },
      },
      keys: [],
    }]);
    expect(feed.recent().at(-1)).toEqual(result.item);
  });

  it("answers a repeated request id with the first outcome and credits once", async () => {
    const { writes, pushed } = recorder();
    const { entities, orders, feed } = await market(writes);
    const payload = pay(2.5);

    const first = feed.dividend(payload);
    // Even if the same amount would now be refused, the retry gets what the first request did.
    await orders.submitOrder(limit("a", "buy", 1, 1));
    await orders.submitOrder(limit("b", "sell", 1, 1));
    const again = feed.dividend(payload);

    expect(again).toEqual({ ...first, fresh: false });
    expect(cash(entities)).toEqual([1050 - 1, 525.55 + 1, 300]);
    expect(pushed.filter(({ entry }) => "feed" in entry)).toHaveLength(1);
  });

  it.each([
    ["trading has not opened", pay(1), "Dividends are paid once trading has opened.", false],
    ["the company is unknown", pay(1, { stockId: "s9" }), "No such company.", true],
    ["the company is missing", { requestId: "r", perShare: 1 }, "No such company.", true],
    ["the amount is too precise", pay(1.005), undefined, true],
    ["the amount is above the opening price before any trade", pay(100.01), undefined, true],
    ["the payload is not an object", "pay", "Malformed request.", true],
  ])("does nothing when %s", async (_case, payload, message, open) => {
    const { writes, pushed } = recorder();
    const { entities, feed } = await market(writes, () => open);
    pushed.length = 0;
    const before = cash(entities);

    expect(() => feed.dividend(payload)).toThrow(FeedRejected);
    if (message) expect(() => feed.dividend(payload)).toThrow(message);
    expect(() => feed.dividend({ ...(payload as object), preview: true })).toThrow(FeedRejected);
    expect(cash(entities)).toEqual(before);
    expect(pushed).toEqual([]);
    expect(feed.recent()).toEqual([]);
  });

  it("limits the amount by the last trade once there is one", async () => {
    const { orders, feed } = await market();
    await orders.submitOrder(limit("a", "buy", 1, 120));

    expect(() => feed.dividend(pay(120.01))).toThrow("more than the last price of ₹120.00");
    expect(feed.dividend(pay(120)).fresh).toBe(true);
  });

  it("previews holders, shares and total without changing anything or using up the request id", async () => {
    const { writes, pushed } = recorder();
    const { entities, feed } = await market(writes);
    pushed.length = 0;
    const payload = pay(0.1);

    const preview = feed.dividend({ ...payload, preview: true });

    expect(preview).toMatchObject({ preview: { holders: 2, shares: 30, total: 3, shorts: 0, charged: 0 }, fresh: false });
    expect(cash(entities)).toEqual([1000, 500.55, 300]);
    expect(pushed).toEqual([]);
    expect(feed.recent()).toEqual([]);
    expect(feed.dividend(payload).fresh).toBe(true);
  });

  it("shows the credit in memory at once, with nothing held as saving, while saves are stuck", async () => {
    const writes = new WriteQueue<Write>(() => new Promise(() => undefined));
    const { orders, feed } = await market(writes);

    feed.dividend(pay(1));

    expect(orders.portfolio("c").saving).toEqual({});
    expect(orders.portfolio("a")).toMatchObject({ cash: 1020, availableCash: 1020, saving: {} });
    expect(writes.size).toBe(2);
  });

  it("charges a short holder from free cash and adds the rest to debt, in the same one write", async () => {
    const { writes, pushed } = recorder();
    const { entities, orders, feed } = await market(writes);
    entities.hydrate({ id: "d", cash: 30, debt: 0, holdings: { s1: -10 }, averageCost: { s1: 110 } });
    await orders.submitOrder(limit("d", "buy", 1, 20)); // ₹20 reserved: ₹10 free
    pushed.length = 0;

    expect(feed.dividend({ ...pay(2.5), preview: true }).preview).toEqual({ holders: 2, shares: 30, total: 75, shorts: 1, charged: 25 });
    const result = feed.dividend(pay(2.5));

    expect(entities.get("d")).toMatchObject({ cash: 20, debt: 15, holdings: { s1: -10 } });
    expect(result.credits).toEqual([{ entityId: "a", amount: 50 }, { entityId: "b", amount: 25 }, { entityId: "d", amount: -25 }]);
    expect(result.preview).toEqual({ holders: 2, shares: 30, total: 75, shorts: 1, charged: 25 });
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.entry).toMatchObject({ feed: { credits: [entities.get("a"), entities.get("b"), entities.get("d")] } });
    // The resting buy can still settle.
    expect(orders.portfolio("d").availableCash).toBe(0);
  });
});

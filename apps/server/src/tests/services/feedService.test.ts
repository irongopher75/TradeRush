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

function setup(writes: WriteQueue<Write> = recorder().writes) {
  const entities = new EntityService();
  const orders = new OrderService(entities, () => true, writes);
  const feed = new FeedService({
    writes,
    entities,
    companies: [company("s1"), company("s2")],
    lastPrice: (stockId) => orders.recentTrades(stockId).at(-1)?.price,
    isTradingOpen: () => true,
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
    expect(pushed).toEqual([{ entry: { feed: { item, credits: [] } }, keys: [] }]);
    expect(feed.recent()).toEqual([item]);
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
    feed.load(saved);
    const next = feed.post("rumour", post()).item;

    expect(feed.recent()).toEqual([...saved.slice(2), next]);
  });

  it("saves a rumour the same way, with its own type", () => {
    const { writes, pushed } = recorder();
    const { feed } = setup(writes);

    const { item } = feed.post("rumour", post());

    expect(item.type).toBe("rumour");
    expect(pushed).toEqual([{ entry: { feed: { item, credits: [] } }, keys: [] }]);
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

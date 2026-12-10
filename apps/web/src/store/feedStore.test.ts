import { beforeEach, describe, expect, it } from "vitest";
import type { FeedItem } from "@trade-rush/shared";
import { addItem, addReceipt, feedStore, markSeen, resetFeed, setRecent } from "./feedStore";

const item = (n: number): FeedItem => ({ id: `i${n}`, type: "news", headline: `h${n}`, postedAt: n });

beforeEach(resetFeed);

describe("feedStore", () => {
  it("starts empty, with no list until the server sends one", () => {
    expect(feedStore.get()).toEqual({ items: null, unread: 0, receipts: {} });
  });

  it("appends an item and counts it unread", () => {
    addItem(item(1));
    addItem(item(2));
    expect(feedStore.get().items).toEqual([item(1), item(2)]);
    expect(feedStore.get().unread).toBe(2);
  });

  it("ignores an id it already has", () => {
    addItem(item(1));
    const before = feedStore.get();
    addItem(item(1));
    expect(feedStore.get()).toBe(before);
  });

  it("keeps the latest 50, dropping the oldest", () => {
    for (let n = 1; n <= 51; n++) addItem(item(n));
    const items = feedStore.get().items!;
    expect(items).toHaveLength(50);
    expect(items[0]!.id).toBe("i2");
    expect(items.at(-1)!.id).toBe("i51");
  });

  it("replaces the list on setRecent without changing unread, even after a reconnect", () => {
    setRecent([item(1), item(2)]);
    expect(feedStore.get().unread).toBe(0);
    addItem(item(3));
    setRecent([item(1), item(2), item(3), item(4)]);
    expect(feedStore.get().items).toHaveLength(4);
    expect(feedStore.get().unread).toBe(1);
  });

  it("records a receipt by item id", () => {
    addReceipt({ itemId: "i1", stockId: "a", amount: 25 });
    expect(feedStore.get().receipts).toEqual({ i1: 25 });
  });

  it("markSeen clears unread", () => {
    addItem(item(1));
    markSeen();
    expect(feedStore.get().unread).toBe(0);
  });

  it("resetFeed empties everything", () => {
    setRecent([item(1)]);
    addItem(item(2));
    addReceipt({ itemId: "i1", stockId: "a", amount: 25 });
    resetFeed();
    expect(feedStore.get()).toEqual({ items: null, unread: 0, receipts: {} });
  });
});

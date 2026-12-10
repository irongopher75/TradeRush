import type { DividendReceipt, FeedItem } from "@trade-rush/shared";
import { createStore } from "./createStore";

const KEPT = 50;

export interface FeedState {
  /** Oldest first. Null until the server's recent feed arrives. */
  items: FeedItem[] | null;
  /** Items that arrived live since the feed was last seen. */
  unread: number;
  /** What this account received, by feed item id. */
  receipts: Record<string, number>;
}

const EMPTY: FeedState = { items: null, unread: 0, receipts: {} };

export const feedStore = createStore(EMPTY);

export const resetFeed = () => feedStore.set(() => EMPTY);

/** Sent on every connect, so it replaces the list and leaves `unread` alone. */
export const setRecent = (items: FeedItem[]) => feedStore.set((state) => ({ ...state, items }));

/** An item can arrive both in the recent list and on its own, so a known id is ignored. */
export const addItem = (item: FeedItem) =>
  feedStore.set((state) => {
    const known = state.items ?? [];
    if (known.some(({ id }) => id === item.id)) return state;
    return { ...state, items: [...known, item].slice(-KEPT), unread: state.unread + 1 };
  });

export const addReceipt = ({ itemId, amount }: DividendReceipt) =>
  feedStore.set((state) => ({ ...state, receipts: { ...state.receipts, [itemId]: amount } }));

export const markSeen = () =>
  feedStore.set((state) => (state.unread === 0 ? state : { ...state, unread: 0 }));

import type { BookSnapshot, Company, Order, PortfolioSnapshot, Trade } from "@trade-rush/shared";
import { createStore } from "./createStore";

export interface MarketState {
  connected: boolean;
  tradingOpen: boolean | null;
  companies: Company[] | null;
  /** Why the companies could not be loaded. */
  error: string | null;
  portfolio: PortfolioSnapshot | null;
  openOrders: Order[] | null;
  books: Record<string, BookSnapshot>;
  /** By stockId, oldest first. */
  trades: Record<string, Trade[]>;
  /** By stockId, your orders and cancels still awaiting the server's answer. */
  sending: Record<string, number>;
}

const EMPTY: MarketState = {
  connected: false,
  tradingOpen: null,
  companies: null,
  error: null,
  portfolio: null,
  openOrders: null,
  books: {},
  trades: {},
  sending: {},
};

export const marketStore = createStore(EMPTY);

export const resetMarket = () => marketStore.set(() => EMPTY);

export const patchMarket = (patch: Partial<MarketState>) =>
  marketStore.set((state) => ({ ...state, ...patch }));

export const applyBook = (book: BookSnapshot) =>
  marketStore.set((state) => ({ ...state, books: { ...state.books, [book.stockId]: book } }));

export const applyRecentTrades = (stockId: string, trades: Trade[]) =>
  marketStore.set((state) => ({ ...state, trades: { ...state.trades, [stockId]: trades } }));

/** Counts one more, or one fewer, order or cancel awaiting its answer for a company. */
export const markSending = (stockId: string, change: 1 | -1) =>
  marketStore.set((state) => {
    const { [stockId]: count = 0, ...others } = state.sending;
    const sending = count + change > 0 ? { ...others, [stockId]: count + change } : others;
    return { ...state, sending };
  });

/** A trade can arrive both in the snapshot and on its own, so a known id is ignored. */
export const applyTrade = (trade: Trade) =>
  marketStore.set((state) => {
    const known = state.trades[trade.stockId] ?? [];
    if (known.some(({ id }) => id === trade.id)) return state;
    return { ...state, trades: { ...state.trades, [trade.stockId]: [...known, trade] } };
  });

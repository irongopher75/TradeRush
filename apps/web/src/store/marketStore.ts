import type {
  BookSnapshot,
  Company,
  GroupState,
  Halt,
  HaltsSnapshot,
  HaltUpdate,
  MarginCallNotice,
  Order,
  PortfolioSnapshot,
  Trade,
} from "@trade-rush/shared";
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
  /** By stockId, the companies whose trading is halted. */
  halts: Record<string, Halt>;
  /** The server's clock less this one's, as of the last halt message: a halt's `until` is the server's. */
  clockOffset: number;
  /** Your margin calls, oldest first, without those dismissed. */
  marginCalls: MarginCallNotice[];
  /** Ids of dismissed notices, kept for the session so a reconnect does not bring them back. */
  dismissedCalls: string[];
  /** The server's word on your group; null until it speaks, which `defaultGroup` stands in for. */
  group: GroupState | null;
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
  halts: {},
  clockOffset: 0,
  marginCalls: [],
  dismissedCalls: [],
  group: null,
};

export const marketStore = createStore(EMPTY);

export const resetMarket = () => marketStore.set(() => EMPTY);

export const patchMarket = (patch: Partial<MarketState>) =>
  marketStore.set((state) => ({ ...state, ...patch }));

export const applyBook = (book: BookSnapshot) =>
  marketStore.set((state) => ({ ...state, books: { ...state.books, [book.stockId]: book } }));

/**
 * Trades from a snapshot (the socket's recent ones after each connect, or the saved history) join
 * the known ones, oldest first, so a reconnect never shortens a history already loaded.
 */
export const applyRecentTrades = (stockId: string, trades: Trade[]) =>
  marketStore.set((state) => {
    const known = state.trades[stockId] ?? [];
    const seen = new Set(known.map(({ id }) => id));
    const merged = [...known, ...trades.filter(({ id }) => !seen.has(id))];
    // Sorted only when something was added from before the latest known trade (stable for equal times).
    return { ...state, trades: { ...state.trades, [stockId]: merged.sort((a, b) => a.executedAt - b.executedAt) } };
  });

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

/** Sent on every connect: replaces every halt. */
export const applyHalts = ({ halts, serverNow }: HaltsSnapshot) =>
  marketStore.set((state) => ({
    ...state,
    halts: Object.fromEntries(halts.map((halt) => [halt.stockId, halt])),
    clockOffset: serverNow - Date.now(),
  }));

/** A halt that starts, changes or (with `halt: null`) ends. */
export const applyHalt = ({ stockId, halt, serverNow }: HaltUpdate) =>
  marketStore.set((state) => {
    const halts = { ...state.halts };
    if (halt) halts[stockId] = halt;
    else delete halts[stockId];
    return {
      ...state,
      halts,
      clockOffset: serverNow - Date.now(),
    };
  });

/** A notice can arrive both on its own and in the recent list, so known and dismissed ids are ignored. */
export const addMarginCalls = (notices: MarginCallNotice[]) =>
  marketStore.set((state) => {
    const fresh = notices.filter(
      ({ id }) => !state.dismissedCalls.includes(id) && !state.marginCalls.some((known) => known.id === id),
    );
    if (fresh.length === 0) return state;
    const marginCalls = [...state.marginCalls, ...fresh].sort((a, b) => a.at - b.at);
    return { ...state, marginCalls };
  });

export const dismissMarginCall = (id: string) =>
  marketStore.set((state) => ({
    ...state,
    marginCalls: state.marginCalls.filter((notice) => notice.id !== id),
    dismissedCalls: [...state.dismissedCalls, id],
  }));

/** A team on its own: no members, its own captain, free to trade. */
export const defaultGroup = (teamName: string): GroupState => ({
  onBreak: false,
  captain: teamName,
  isCaptain: true,
  members: [],
  invites: [],
});

/** Sent whole on every change and on connect: replaces the last. */
export const applyGroup = (group: GroupState) => marketStore.set((state) => ({ ...state, group }));

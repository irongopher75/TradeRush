import type { Order, OrderSide } from "@trade-rush/shared";
import { BOT_ORDER_SHARE, BOT_QUIET_MS, BOT_QUOTE_SPREAD, BOT_SIGNAL_MOVE } from "../../config/constants.js";
import { roundMoney } from "../entities/entity.js";

export type BotKind = "momentum" | "contrarian";

export interface StockView {
  stockId: string;
  lastPrice: number;
  /** price BOT_SIGNAL_WINDOW_MS ago, null if unknown */
  priceAgo: number | null;
  lastTradeAt: number;
  halted: boolean;
}

export interface BotView {
  kind: BotKind;
  now: number;
  freeCash: number;
  freeHoldings: Record<string, number>;
  capital: number;
  stocks: StockView[];
  ownOrders: Order[];
  lastProbe: Record<string, OrderSide>;
}

export type BotAction =
  | { kind: "order"; stockId: string; side: OrderSide; price: number; quantity: number }
  | { kind: "quote"; stockId: string; bid: number; ask: number; quantity: number };

/** Tolerance so an exact 1.00% move in whole paise is not lost to floating-point error. */
const EPSILON = 1e-9;

export function quotePrices(lastPrice: number): { bid: number; ask: number } {
  return { bid: roundMoney(lastPrice * (1 - BOT_QUOTE_SPREAD)), ask: roundMoney(lastPrice * (1 + BOT_QUOTE_SPREAD)) };
}

/** A jittered size of at most BOT_ORDER_SHARE of capital, and never below one share. */
export function orderSize(capital: number, price: number, random: () => number): number {
  return Math.max(1, Math.floor(((0.5 + 0.5 * random()) * BOT_ORDER_SHARE * capital) / price));
}

/** The direction of a move of at least BOT_SIGNAL_MOVE over the window, or null. */
function signal(stock: StockView): "up" | "down" | null {
  if (stock.priceAgo === null) return null;
  const change = (stock.lastPrice - stock.priceAgo) / stock.priceAgo;
  if (change >= BOT_SIGNAL_MOVE - EPSILON) return "up";
  if (change <= -BOT_SIGNAL_MOVE + EPSILON) return "down";
  return null;
}

/** At most one action: a candidate per tradable stock, one picked at random, sized within free cash and holdings. */
export function decide(view: BotView, random: () => number): BotAction | null {
  const buyCap = (price: number) => Math.floor(view.freeCash / price);
  const sellCap = (stockId: string) => Math.max(0, Math.floor(view.freeHoldings[stockId] ?? 0));
  const rests = (stockId: string, side?: OrderSide, price?: number) =>
    view.ownOrders.some((o) => o.stockId === stockId && (side === undefined || (o.side === side && o.price === price)));

  const candidates: { action: BotAction; cap: number }[] = [];
  for (const stock of view.stocks) {
    if (stock.halted) continue;
    const { stockId } = stock;
    const { bid, ask } = quotePrices(stock.lastPrice);
    const order = (side: OrderSide) => {
      const price = side === "buy" ? ask : bid;
      candidates.push({ action: { kind: "order", stockId, side, price, quantity: 0 }, cap: side === "buy" ? buyCap(price) : sellCap(stockId) });
    };

    const move = signal(stock);
    if (move) {
      order((move === "up") === (view.kind === "momentum") ? "buy" : "sell");
      continue;
    }
    if (view.now - stock.lastTradeAt < BOT_QUIET_MS) continue;
    if (view.kind === "contrarian") {
      if (!(rests(stockId, "buy", bid) && rests(stockId, "sell", ask)))
        candidates.push({ action: { kind: "quote", stockId, bid, ask, quantity: 0 }, cap: Math.min(buyCap(bid), sellCap(stockId)) });
    } else if (!rests(stockId)) order(view.lastProbe[stockId] === "buy" ? "sell" : "buy");
  }

  const viable = candidates.filter((c) => c.cap > 0);
  if (viable.length === 0) return null;
  const { action, cap } = viable[Math.floor(random() * viable.length)]!;
  const price = action.kind === "order" ? action.price : action.ask;
  return { ...action, quantity: Math.min(orderSize(view.capital, price, random), cap) };
}

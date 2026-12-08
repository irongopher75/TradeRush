export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit";
export type OrderStatus = "open" | "partial" | "filled" | "cancelled";

export type Risk = "low" | "medium" | "high";

export interface Company {
  id: string;
  symbol: string;
  name: string;
  sector: string;
  risk: Risk;
  profile: string;
  openingPrice: number;
}

export type Role = "participant" | "bank" | "regulator" | "bigscreen" | "admin";

export interface AuthRequest {
  teamName: string;
  pin: string;
}

export interface Session {
  token: string;
  teamName: string;
  role: Role;
}

export interface NameStatus {
  taken: boolean;
  registrationOpen: boolean;
}

/** What a session token says about its holder. */
export interface TokenClaims {
  entityId: string;
  role: Role;
  teamName: string;
}

export interface Order {
  id: string;
  entityId: string;
  stockId: string;
  side: OrderSide;
  type: OrderType;
  /** Required for limit orders, ignored for market orders. */
  price?: number;
  quantity: number;
  filledQuantity: number;
  status: OrderStatus;
  createdAt: number;
}

export interface Trade {
  id: string;
  stockId: string;
  buyOrderId: string;
  sellOrderId: string;
  price: number;
  quantity: number;
  executedAt: number;
}

export interface OrderBook {
  stockId: string;
  bids: Order[];
  asks: Order[];
}

export interface Portfolio {
  id: string;
  cash: number;
  holdings: Record<string, number>;
  /** Average price paid per share by stockId, 4 decimals. 0 when nothing is held. */
  averageCost: Record<string, number>;
  /** Margin loan balance. Always 0 until Phase 6 introduces margin. */
  debt: number;
}

export interface PriceLevel {
  price: number;
  /** Unfilled shares at this price, from every order there. */
  quantity: number;
}

/** What participants see of a book: totals by price, best first, with no owners. */
export interface BookSnapshot {
  stockId: string;
  bids: PriceLevel[];
  asks: PriceLevel[];
}

/** A portfolio plus what its open orders have not already committed. */
export interface PortfolioSnapshot extends Portfolio {
  availableCash: number;
  availableHoldings: Record<string, number>;
}

export interface SubmitOrderPayload {
  stockId: string;
  side: OrderSide;
  type: OrderType;
  price?: number;
  quantity: number;
  /** The latest moment, on the server's clock in ms, at which it may still be executed. */
  expiresAt?: number;
}

export interface CancelOrderPayload {
  stockId: string;
  orderId: string;
}

export type OrderResult = { ok: true; order: Order } | { ok: false; error: string };

/** `serverTime` is the server's clock in ms, from which a client judges `expiresAt`. */
export type OrderAck = (response: OrderResult & { serverTime: number }) => void;

export interface ClientToServerEvents {
  "stock:subscribe": (stockId: string) => void;
  "stock:unsubscribe": (stockId: string) => void;
  "order:submit": (payload: SubmitOrderPayload, ack: OrderAck) => void;
  "order:cancel": (payload: CancelOrderPayload, ack: OrderAck) => void;
}

export interface ServerToClientEvents {
  "market:status": (status: { tradingOpen: boolean; serverTime: number }) => void;
  "portfolio:update": (portfolio: PortfolioSnapshot) => void;
  "orders:open": (orders: Order[]) => void;
  "book:update": (book: BookSnapshot) => void;
  "trades:recent": (payload: { stockId: string; trades: Trade[] }) => void;
  "trade:executed": (trade: Trade) => void;
}

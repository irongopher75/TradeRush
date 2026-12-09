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
  /** Absent for an organizer, who has no entity. */
  entityId?: string;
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
  /**
   * By stockId, about how many ms until this entity's last order touching it is saved. Only
   * stocks with something unsaved appear.
   */
  saving: Record<string, number>;
}

export interface SubmitOrderPayload {
  stockId: string;
  side: OrderSide;
  type: OrderType;
  price?: number;
  quantity: number;
}

export interface CancelOrderPayload {
  stockId: string;
  orderId: string;
}

export type OrderResult = { ok: true; order: Order } | { ok: false; error: string };

export type OrderAck = (response: OrderResult) => void;

export type FeedType = "news" | "rumour" | "dividend";

export interface FeedItem {
  id: string;
  type: FeedType;
  stockId?: string;
  headline: string;
  body?: string;
  /** rupees per share, dividends only */
  perShare?: number;
  postedAt: number;
}

export interface PostFeedPayload {
  requestId: string;
  stockId?: string;
  headline: string;
  body?: string;
}

export interface DividendPayload {
  requestId: string;
  stockId: string;
  perShare: number;
  preview?: boolean;
}

export interface DividendPreview {
  holders: number;
  shares: number;
  total: number;
}

export interface DividendReceipt {
  itemId: string;
  stockId: string;
  amount: number;
}

export interface OrganizerRequest {
  name: string;
  passphrase: string;
}

export type AdminResult =
  | { ok: true; item: FeedItem }
  | { ok: true; preview: DividendPreview }
  | { ok: false; error: string };

export type AdminAck = (response: AdminResult) => void;

export interface ClientToServerEvents {
  "stock:subscribe": (stockId: string) => void;
  "stock:unsubscribe": (stockId: string) => void;
  "order:submit": (payload: SubmitOrderPayload, ack: OrderAck) => void;
  "order:cancel": (payload: CancelOrderPayload, ack: OrderAck) => void;
  "admin:news": (payload: PostFeedPayload, ack: AdminAck) => void;
  "admin:rumour": (payload: PostFeedPayload, ack: AdminAck) => void;
  "admin:dividend": (payload: DividendPayload, ack: AdminAck) => void;
}

export interface ServerToClientEvents {
  "market:status": (status: { tradingOpen: boolean }) => void;
  "portfolio:update": (portfolio: PortfolioSnapshot) => void;
  "orders:open": (orders: Order[]) => void;
  "book:update": (book: BookSnapshot) => void;
  "trades:recent": (payload: { stockId: string; trades: Trade[] }) => void;
  "trade:executed": (trade: Trade) => void;
  /** Oldest first. */
  "feed:recent": (items: FeedItem[]) => void;
  "feed:item": (item: FeedItem) => void;
  "dividend:received": (receipt: DividendReceipt) => void;
}

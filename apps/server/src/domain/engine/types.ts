export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit";
export type OrderStatus = "open" | "partial" | "filled" | "cancelled";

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

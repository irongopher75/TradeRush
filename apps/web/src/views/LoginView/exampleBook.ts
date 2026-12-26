import type { BookSnapshot, Order } from "@trade-rush/shared";

/** A made-up order book, so that a newcomer can read the real one. The page says it is an example. */
export const EXAMPLE_PRICE = 200;

export const EXAMPLE_BOOK: BookSnapshot = {
  stockId: "example",
  bids: [
    { price: 198, quantity: 2 },
    { price: 196, quantity: 4 },
    { price: 195, quantity: 5 },
    { price: 192, quantity: 6 },
    { price: 190, quantity: 8 },
  ],
  asks: [
    { price: 201, quantity: 3 },
    { price: 203, quantity: 3 },
    { price: 205, quantity: 5 },
    { price: 208, quantity: 7 },
    { price: 210, quantity: 8 },
  ],
};

export const EXAMPLE_ORDERS: Order[] = [
  {
    id: "example",
    entityId: "example",
    stockId: "example",
    side: "buy",
    type: "limit",
    price: 196,
    quantity: 2,
    filledQuantity: 0,
    status: "open",
    createdAt: 0,
  },
];

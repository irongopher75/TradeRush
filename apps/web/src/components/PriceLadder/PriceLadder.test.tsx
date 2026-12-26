import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BookSnapshot, Order, PriceLevel } from "@trade-rush/shared";
import { PriceLadder } from "./PriceLadder";

const level = (price: number, quantity = 10): PriceLevel => ({ price, quantity });
/** Levels arrive best first: asks rising, bids falling. */
const book = (asks: PriceLevel[], bids: PriceLevel[], stockId = "nexo"): BookSnapshot => ({
  stockId,
  asks,
  bids,
});
const side = (name: "Sell offers" | "Buy offers") => screen.getByRole("rowgroup", { name });
/** The offer rows of one side, lowest price first, without its heading row. */
const offers = (name: "Sell offers" | "Buy offers") =>
  within(side(name)).queryAllByRole("row").slice(1);
const prices = (name: "Sell offers" | "Buy offers") =>
  offers(name).map((row) => within(row).getAllByRole("cell")[0]!.textContent);
/** How many blocks the first level of a side is drawn with. */
const blocks = (name: "Sell offers" | "Buy offers") =>
  offers(name)[0]!.style.getPropertyValue("--blocks");
const order = (side: Order["side"], price: number, quantity: number, stockId = "nexo") =>
  ({
    id: `${side}-${price}-${quantity}-${stockId}`,
    stockId,
    side,
    price,
    quantity: quantity + 1,
    filledQuantity: 1,
  }) as Order;

describe("PriceLadder", () => {
  it("puts the best offer of each side nearest the last price", () => {
    const { container } = render(
      <PriceLadder
        book={book([level(100), level(110)], [level(90), level(80)])}
        lastPrice={95}
        live
      />,
    );

    // Prices rise from left to right: buyers, the last price, sellers.
    expect(prices("Buy offers")).toEqual(["₹80.00", "₹90.00"]);
    expect(prices("Sell offers")).toEqual(["₹100.00", "₹110.00"]);
    expect(container.textContent).toMatch(/₹90\.00.*Last price.*₹95\.00.*Sell offers.*₹100\.00/);
    expect(screen.getByRole("columnheader", { name: "Price" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Shares" })).toBeInTheDocument();
    expect(
      screen.getByText(
        /Black blocks are people waiting to buy, white blocks are people waiting to sell\./,
      ),
    ).toBeInTheDocument();
  });

  it("heads the panel as the order book", () => {
    render(<PriceLadder book={null} lastPrice={200} live />);

    expect(screen.getByRole("region", { name: "Order book" })).toBeInTheDocument();
  });

  it("stacks a block for each share while they fit, and says so", () => {
    render(<PriceLadder book={book([level(100, 3)], [level(90, 8)])} lastPrice={95} live />);

    expect(blocks("Buy offers")).toBe("8");
    expect(blocks("Sell offers")).toBe("3");
    expect(screen.getByText(/One block is 1 share\./)).toBeInTheDocument();
  });

  it("lets a block stand for more shares when a queue is long, on one scale for both sides", () => {
    render(<PriceLadder book={book([level(100, 25)], [level(90, 1000)])} lastPrice={95} live />);

    // 1,000 shares in at most 8 blocks: 200 each. Part of a block is still drawn.
    expect(blocks("Buy offers")).toBe("5");
    expect(blocks("Sell offers")).toBe("1");
    expect(screen.getByText(/One block is 200 shares\./)).toBeInTheDocument();
    expect(offers("Buy offers")[0]).toHaveTextContent("1,000");
  });

  it("marks the shares that are yours at a price, in blocks and in words", () => {
    render(
      <PriceLadder
        book={book([level(100, 6)], [level(90, 8), level(89, 4)])}
        ownOrders={[
          order("buy", 90, 2),
          order("buy", 90, 1),
          order("sell", 90, 5),
          order("buy", 90, 4, "crst"),
        ]}
        lastPrice={95}
        live
      />,
    );
    const [low, best] = offers("Buy offers");

    expect(best!.style.getPropertyValue("--yours")).toBe("3");
    expect(best).toHaveTextContent("3 yours");
    expect(low).not.toHaveTextContent("yours");
    expect(offers("Sell offers")[0]).not.toHaveTextContent("yours");
  });

  it("keeps the five best levels of a side", () => {
    const asks = Array.from({ length: 10 }, (_, i) => level(101 + i));
    const bids = Array.from({ length: 10 }, (_, i) => level(99 - i));
    render(<PriceLadder book={book(asks, bids)} lastPrice={100} live />);

    expect(prices("Sell offers")).toHaveLength(5);
    expect(prices("Sell offers")[0]).toBe("₹101.00");
    expect(prices("Sell offers")[4]).toBe("₹105.00");
    expect(prices("Buy offers")).toHaveLength(5);
    expect(prices("Buy offers")[0]).toBe("₹95.00");
    expect(prices("Buy offers")[4]).toBe("₹99.00");
  });

  it("says which sides have no offers", () => {
    render(<PriceLadder book={book([], [])} lastPrice={200} live />);

    expect(side("Sell offers")).toHaveTextContent("No sell offers yet.");
    expect(side("Buy offers")).toHaveTextContent("No buy offers yet.");
    expect(screen.getByText("₹200.00")).toBeInTheDocument();
  });

  it("holds its place while the offers load, without claiming there are none", () => {
    render(<PriceLadder book={null} lastPrice={200} live />);

    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(offers("Sell offers")).toHaveLength(3);
    expect(offers("Buy offers")).toHaveLength(3);
    expect(screen.queryByText(/No (sell|buy) offers yet/)).not.toBeInTheDocument();
    expect(screen.getByText("₹200.00")).toBeInTheDocument();
  });

  it("labels stale figures", () => {
    const { rerender } = render(<PriceLadder book={book([], [])} lastPrice={200} live />);
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();

    rerender(<PriceLadder book={book([], [])} lastPrice={200} live={false} />);

    expect(screen.getByText("Not live")).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveAttribute("data-live", "false");
  });

  it("does not call offers stale before there are any to show", () => {
    render(<PriceLadder book={null} lastPrice={200} live={false} />);

    expect(screen.queryByText("Not live")).not.toBeInTheDocument();
  });

  it("holds the place of a last price not yet known, and does not flash it in", () => {
    const ladder = (lastPrice: number | null) => (
      <PriceLadder book={book([], [])} lastPrice={lastPrice} live />
    );
    const { rerender } = render(ladder(null));
    expect(screen.getByText("Last price").nextElementSibling).toHaveTextContent("Loading");

    rerender(ladder(201));

    expect(screen.getByText("₹201.00")).not.toHaveAttribute("data-flash");
  });

  it("flashes a new last price, but not another company's price", () => {
    const ladder = (stockId: string, lastPrice: number) => (
      <PriceLadder book={book([], [], stockId)} lastPrice={lastPrice} live />
    );
    const { rerender } = render(ladder("nexo", 200));

    rerender(ladder("nexo", 201));
    expect(screen.getByText("₹201.00")).toHaveAttribute("data-flash", "up");

    rerender(ladder("crst", 90));
    expect(screen.getByText("₹90.00")).not.toHaveAttribute("data-flash");
  });
});

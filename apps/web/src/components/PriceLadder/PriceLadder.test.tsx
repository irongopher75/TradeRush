import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BookSnapshot, Company, PriceLevel } from "@trade-rush/shared";
import { PriceLadder } from "./PriceLadder";

const company: Company = {
  id: "nexo",
  symbol: "NEXO",
  name: "Nexora",
  sector: "Technology",
  risk: "high",
  profile: "Builds cloud software for businesses.",
  openingPrice: 200,
};
const level = (price: number, quantity = 10): PriceLevel => ({ price, quantity });
/** Levels arrive best first: asks rising, bids falling. */
const book = (asks: PriceLevel[], bids: PriceLevel[], stockId = "nexo"): BookSnapshot => ({
  stockId,
  asks,
  bids,
});
const side = (name: "Sell offers" | "Buy offers") => screen.getByRole("rowgroup", { name });
/** The offer rows of one side, top to bottom, without its heading row. */
const offers = (name: "Sell offers" | "Buy offers") =>
  within(side(name)).queryAllByRole("row").slice(1);
const prices = (name: "Sell offers" | "Buy offers") =>
  offers(name).map((row) => within(row).getAllByRole("cell")[0]!.textContent);

describe("PriceLadder", () => {
  it("puts the best offer of each side nearest the last price", () => {
    const { container } = render(
      <PriceLadder
        company={company}
        book={book([level(100), level(110)], [level(90), level(80)])}
        lastPrice={95}
        live
      />,
    );

    expect(prices("Sell offers")).toEqual(["₹110.00", "₹100.00"]);
    expect(prices("Buy offers")).toEqual(["₹90.00", "₹80.00"]);
    expect(container.textContent).toMatch(/₹100\.00.*Last price.*₹95\.00.*Buy offers.*₹90\.00/);
    expect(screen.getByRole("columnheader", { name: "Price" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Shares" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Sell offers are prices people will sell at. Buy offers are prices people will pay.",
      ),
    ).toBeInTheDocument();
  });

  it("heads the panel with the company, its sector, risk and profile", () => {
    render(<PriceLadder company={company} book={null} lastPrice={200} live />);

    expect(screen.getByRole("region", { name: "Nexora" })).toHaveTextContent(
      "Technology, high risk. Builds cloud software for businesses.",
    );
  });

  it("sizes each depth bar against the largest level of either side", () => {
    render(
      <PriceLadder
        company={company}
        book={book([level(100, 25)], [level(90, 1000)])}
        lastPrice={95}
        live
      />,
    );
    const depth = (name: "Sell offers" | "Buy offers") =>
      offers(name)[0]!.style.getPropertyValue("--depth");

    expect(depth("Buy offers")).toBe("100%");
    expect(depth("Sell offers")).toBe("2.5%");
    expect(offers("Buy offers")[0]).toHaveTextContent("1,000");
  });

  it("keeps the eight best levels of a side", () => {
    const asks = Array.from({ length: 10 }, (_, i) => level(101 + i));
    const bids = Array.from({ length: 10 }, (_, i) => level(99 - i));
    render(<PriceLadder company={company} book={book(asks, bids)} lastPrice={100} live />);

    expect(prices("Sell offers")).toHaveLength(8);
    expect(prices("Sell offers")[0]).toBe("₹108.00");
    expect(prices("Sell offers")[7]).toBe("₹101.00");
    expect(prices("Buy offers")).toHaveLength(8);
    expect(prices("Buy offers")[7]).toBe("₹92.00");
  });

  it("says which sides have no offers", () => {
    render(<PriceLadder company={company} book={book([], [])} lastPrice={200} live />);

    expect(side("Sell offers")).toHaveTextContent("No sell offers yet.");
    expect(side("Buy offers")).toHaveTextContent("No buy offers yet.");
    expect(screen.getByText("₹200.00")).toBeInTheDocument();
  });

  it("holds its place while the offers load, without claiming there are none", () => {
    render(<PriceLadder company={company} book={null} lastPrice={200} live />);

    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(offers("Sell offers")).toHaveLength(3);
    expect(offers("Buy offers")).toHaveLength(3);
    expect(screen.queryByText(/No (sell|buy) offers yet/)).not.toBeInTheDocument();
    expect(screen.getByText("₹200.00")).toBeInTheDocument();
  });

  it("labels stale figures", () => {
    const { rerender } = render(
      <PriceLadder company={company} book={book([], [])} lastPrice={200} live />,
    );
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();

    rerender(<PriceLadder company={company} book={book([], [])} lastPrice={200} live={false} />);

    expect(screen.getByText("Not live")).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveAttribute("data-live", "false");
  });

  it("does not call offers stale before there are any to show", () => {
    render(<PriceLadder company={company} book={null} lastPrice={200} live={false} />);

    expect(screen.queryByText("Not live")).not.toBeInTheDocument();
  });

  it("holds the place of a last price not yet known, and does not flash it in", () => {
    const ladder = (lastPrice: number | null) => (
      <PriceLadder company={company} book={book([], [])} lastPrice={lastPrice} live />
    );
    const { rerender } = render(ladder(null));
    expect(screen.getByText("Last price").nextElementSibling).toHaveTextContent("Loading");

    rerender(ladder(201));

    expect(screen.getByText("₹201.00")).not.toHaveAttribute("data-flash");
  });

  it("flashes a new last price, but not another company's price", () => {
    const ladder = (stockId: string, lastPrice: number) => (
      <PriceLadder company={company} book={book([], [], stockId)} lastPrice={lastPrice} live />
    );
    const { rerender } = render(ladder("nexo", 200));

    rerender(ladder("nexo", 201));
    expect(screen.getByText("₹201.00")).toHaveAttribute("data-flash", "up");

    rerender(ladder("crst", 90));
    expect(screen.getByText("₹90.00")).not.toHaveAttribute("data-flash");
  });
});

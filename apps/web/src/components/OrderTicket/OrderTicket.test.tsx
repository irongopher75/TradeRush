import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { lockedMessage, shortLockedSellMessage } from "@trade-rush/shared";
import type { BookSnapshot, Company, GroupState, Order, PortfolioSnapshot } from "@trade-rush/shared";
import { OrderTicket, type OrderTicketProps } from "./OrderTicket";

const company: Company = {
  id: "nexo",
  symbol: "NEXO",
  name: "Nexora",
  sector: "Technology",
  risk: "high",
  profile: "Builds cloud software for businesses.",
  openingPrice: 200,
};
const portfolio: PortfolioSnapshot = {
  id: "me",
  cash: 1000,
  availableCash: 500,
  holdings: { nexo: 20 },
  availableHoldings: { nexo: 5 },
  averageCost: { nexo: 90 },
  debt: 0,
  saving: {},
  risk: {
    marginOn: false,
    ratio: null,
    loanLimit: 100000,
    borrowable: 0,
    shortLimit: 50000,
    shortAllowance: 0,
    buyRoom: {},
    inCall: false,
  },
};
const book: BookSnapshot = {
  stockId: "nexo",
  asks: [{ price: 100, quantity: 10 }],
  bids: [{ price: 95, quantity: 10 }],
};
const own = (stockId: string, side: "buy" | "sell", price: number, quantity: number): Order => ({
  id: `${stockId}-${side}`,
  entityId: "me",
  stockId,
  side,
  type: "limit",
  price,
  quantity,
  filledQuantity: 0,
  status: "open",
  createdAt: 0,
});

const onReview = vi.fn();

function setup(props: Partial<OrderTicketProps> = {}) {
  onReview.mockReset();
  const all: OrderTicketProps = {
    company,
    book,
    mark: 100,
    halt: null,
    now: 0,
    ownOrders: [],
    portfolio,
    tradingOpen: true,
    connected: true,
    onReview,
    ...props,
  };
  const view = render(<OrderTicket {...all} />);
  return {
    rerender: (next: Partial<OrderTicketProps>) =>
      view.rerender(<OrderTicket {...all} {...next} />),
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const review = () => button("Review order");
const shares = () => screen.getByLabelText("Shares");
const price = () => screen.getByLabelText("Price per share (₹)");
const press = (name: string | RegExp) => userEvent.click(button(name));
const enter = async (field: HTMLElement, value: string) => {
  await userEvent.clear(field);
  if (value) await userEvent.type(field, value);
};

describe("OrderTicket", () => {
  it("opens on a buy limit order that explains both order types and shows cash free", () => {
    setup();

    expect(button("Buy")).toHaveAttribute("aria-pressed", "true");
    expect(button("Sell")).toHaveAttribute("aria-pressed", "false");
    expect(button(/^Limit/)).toHaveAttribute("aria-pressed", "true");
    expect(button(/^Market/)).toHaveTextContent("Trades now at the best offers.");
    expect(button(/^Limit/)).toHaveTextContent("Waits until someone accepts your price.");
    expect(screen.getByText("Cash free").parentElement).toHaveTextContent("₹500.00");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the shares free on a sell", async () => {
    setup();
    await press("Sell");

    expect(screen.getByText("Shares free").parentElement).toHaveTextContent("5");
    expect(screen.queryByText("Cash free")).not.toBeInTheDocument();
  });

  it.each(["", "0", "1.5", "1e9"])("blocks %j shares with a reason", async (typed) => {
    setup();
    await enter(price(), "100");
    await enter(shares(), typed);

    expect(review()).toBeDisabled();
    expect(
      screen.getByText(
        typed
          ? "Enter a whole number of shares from 1 to 10,00,000."
          : "Enter the number of shares.",
      ),
    ).toBeVisible();
    await userEvent.type(shares(), "{Enter}");
    expect(onReview).not.toHaveBeenCalled();
  });

  it.each([
    ["100.005", "Enter a price above ₹0, with at most two decimals."],
    ["0", "Enter a price above ₹0, with at most two decimals."],
    ["1,000", "Enter a price above ₹0, with at most two decimals."],
    ["1000001", "The highest price is ₹10,00,000.00."],
    ["", "Enter a price per share."],
  ])("blocks a price of %j with a reason", async (typed, reason) => {
    setup();
    await enter(shares(), "1");
    await enter(price(), typed);

    expect(review()).toBeDisabled();
    expect(screen.getByText(reason)).toBeVisible();
  });

  it("describes the blocked button with what is wrong in each field", async () => {
    setup();
    await enter(shares(), "1.5");
    await enter(price(), "100.005");

    expect(review()).toHaveAccessibleDescription(
      "Enter a whole number of shares from 1 to 10,00,000. Enter a price above ₹0, with at most two decimals.",
    );
  });

  it("hands over a limit order as typed", async () => {
    setup();
    await enter(shares(), "2");
    await enter(price(), "99.5");
    await press("Review order");

    expect(onReview.mock.calls).toEqual([
      [{ stockId: "nexo", side: "buy", type: "limit", price: 99.5, quantity: 2 }],
    ]);
  });

  it("hands over a market order without a price", async () => {
    setup();
    await enter(price(), "99");
    await press("Sell");
    await press(/^Market/);
    expect(screen.queryByLabelText("Price per share (₹)")).not.toBeInTheDocument();

    await userEvent.type(shares(), "3{Enter}");

    expect(onReview.mock.calls).toStrictEqual([
      [{ stockId: "nexo", side: "sell", type: "market", quantity: 3 }],
    ]);
  });

  it("disables ordering before the market opens", () => {
    const { rerender } = setup({ tradingOpen: false, book: { ...book, asks: [], bids: [] } });

    expect(screen.getByText("Trading has not started yet.")).toBeVisible();
    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription("Trading has not started yet.");
    expect(shares()).toBeDisabled();
    expect(button("Sell")).toBeDisabled();
    expect(screen.queryByText(/offers yet/)).not.toBeInTheDocument();

    rerender({ tradingOpen: true, book });
    expect(shares()).toBeEnabled();
    expect(screen.queryByText("Trading has not started yet.")).not.toBeInTheDocument();
  });

  it("shuts the ticket for a halted company with a countdown to the resume, then opens by itself", async () => {
    const halt = { stockId: "nexo", until: 45_000, reason: "breaker" } as const;
    const { rerender } = setup();
    await enter(shares(), "1");
    await enter(price(), "100");
    rerender({ halt, now: 0 });

    const said = "Trading in Nexora is halted. It resumes in 0:45.";
    expect(screen.getByText(said)).toBeVisible();
    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription(said);
    expect(shares()).toBeDisabled();

    rerender({ halt, now: 40_500 });
    expect(screen.getByText("Trading in Nexora is halted. It resumes in 0:05.")).toBeVisible();

    rerender({ halt: null, now: 46_000 });
    expect(review()).toBeEnabled();
    expect(shares()).toHaveValue("1");
  });

  it("never counts below nothing while waiting for the resume", () => {
    setup({ halt: { stockId: "nexo", until: 45_000, reason: "breaker" }, now: 50_000 });
    expect(screen.getByText("Trading in Nexora is halted. It resumes in a moment.")).toBeVisible();
    expect(screen.queryByText(/-/)).not.toBeInTheDocument();
  });

  it("says an organizer's open-ended halt has no set end", () => {
    setup({ halt: { stockId: "nexo", until: null, reason: "manual" } });
    expect(screen.getByText("Trading in Nexora is halted by the organizers.")).toBeVisible();
    expect(review()).toBeDisabled();
  });

  it("marks a sell past the shares free as a short sale while margin trading is on", async () => {
    setup({
      portfolio: { ...portfolio, risk: { ...portfolio.risk, marginOn: true, shortAllowance: 5000 } },
    });
    await press("Sell");
    await enter(price(), "100");
    await enter(shares(), "5");
    expect(screen.queryByText("Short sale")).not.toBeInTheDocument();

    await enter(shares(), "25");
    expect(screen.getByText("Short sale")).toBeInTheDocument();
    expect(screen.getByText("You can short about ₹3,000.00 more.")).toBeVisible();
    expect(review()).toBeEnabled();
  });

  it("refuses a short sale over the allowance in the server's words", async () => {
    setup({
      portfolio: { ...portfolio, risk: { ...portfolio.risk, marginOn: true, shortAllowance: 1000 } },
    });
    await press("Sell");
    await enter(price(), "100");
    await enter(shares(), "16");

    expect(screen.getByRole("alert")).toHaveTextContent(
      "This short sale is over your limit. You can short about ₹1,000.00 more.",
    );
    expect(screen.queryByText(/more\.$/, { selector: "[id$='-hint']" })).not.toBeInTheDocument();
    expect(review()).toBeDisabled();
  });

  it("keeps the old refusal for a sell past the shares free while margin trading is off", async () => {
    setup();
    await press("Sell");
    await enter(price(), "100");
    await enter(shares(), "6");
    expect(screen.getByRole("alert")).toHaveTextContent("You can sell up to 5 shares.");
    expect(screen.queryByText("Short sale")).not.toBeInTheDocument();
  });

  it("says it is offline and keeps what was typed", async () => {
    const { rerender } = setup();
    await enter(shares(), "1");
    await enter(price(), "100");

    rerender({ connected: false });

    expect(review()).toBeDisabled();
    expect(
      screen.getByText("You are offline. Ordering is paused until you reconnect."),
    ).toBeVisible();
    expect(shares()).toHaveValue("1");
  });

  it.each([
    [{ tradingOpen: null }, "Checking whether trading is open."],
    [{ portfolio: null }, "Loading your portfolio."],
  ])("waits while %j", (props, reason) => {
    setup(props);

    expect(review()).toBeDisabled();
    expect(screen.getByText(reason)).toBeVisible();
  });

  it.each([
    ["Buy", { ...book, asks: [] }, "No sell offers yet. Place a limit order to be first."],
    ["Sell", { ...book, bids: [] }, "No buy offers yet. Place a limit order to be first."],
  ])("offers no market %s with nothing to match", async (side, empty, reason) => {
    setup({ book: empty });
    await press(side);

    expect(button(/^Market/)).toBeDisabled();
    expect(screen.getByText(reason)).toBeVisible();
  });

  it("blocks a market order whose offers have gone", async () => {
    const { rerender } = setup();
    await press(/^Market/);
    await enter(shares(), "1");
    expect(review()).toBeEnabled();

    rerender({ book: { ...book, asks: [] } });

    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription(
      "No sell offers yet. Place a limit order to be first.",
    );
  });

  it("does not count your own offers, or let another company's orders hide these", () => {
    const { rerender } = setup({ ownOrders: [own("crst", "sell", 100, 10)] });
    expect(button(/^Market/)).toBeEnabled();

    rerender({ ownOrders: [own("nexo", "sell", 100, 10)] });
    expect(button(/^Market/)).toBeDisabled();
  });

  it("waits for this company's offers", () => {
    setup({ book: { ...book, stockId: "crst" } });

    expect(button(/^Market/)).toBeDisabled();
    expect(screen.getByText("Loading offers.")).toBeVisible();
  });

  it.each([
    ["6", "100", "To buy this you need ₹600.00, and you have ₹500.00 free."],
    ["5", "100.01", "To buy this you need ₹500.05, and you have ₹500.00 free."],
  ])("blocks a buy of %s at %s that cash free does not cover", async (count, at, reason) => {
    setup();
    await enter(shares(), count);
    await enter(price(), at);

    expect(review()).toBeDisabled();
    expect(shares()).toHaveAccessibleDescription(reason);
  });

  it("allows a buy that uses all the cash free", async () => {
    setup({ portfolio: { ...portfolio, availableCash: 0.3 } });
    await enter(shares(), "3");
    await enter(price(), "0.1");

    expect(review()).toBeEnabled();
  });

  it("blocks a market buy the offers put beyond cash free", async () => {
    setup();
    await press(/^Market/);
    await enter(shares(), "6");

    const alert = "You do not have enough cash free for this at the current offers.";
    expect(screen.getByRole("alert").textContent).toBe(alert);
    expect(shares()).toHaveAccessibleDescription(
      `You need about ₹600.00 and have ₹500.00 free. ${alert}`,
    );
    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription(alert);
  });

  it("shows no shares free, not a negative number, while short", async () => {
    setup({ portfolio: { ...portfolio, availableHoldings: { nexo: -10 } } });
    await press("Sell");
    expect(screen.getByText("Shares free").parentElement).toHaveTextContent("Shares free0");
  });

  it.each([
    [{ nexo: 5 }, "You can sell up to 5 shares."],
    [{ nexo: 1 }, "You can sell up to 1 share."],
    [{}, "You have no shares of this company free to sell."],
  ])("blocks selling more than is free in %j", async (availableHoldings, reason) => {
    setup({ portfolio: { ...portfolio, availableHoldings } });
    await press("Sell");
    await enter(shares(), "6");
    await enter(price(), "100");

    expect(shares()).toHaveAccessibleDescription(reason);
    expect(review()).toHaveAccessibleDescription(reason);
    expect(review()).toBeDisabled();
  });

  it("starts afresh for another company, so a price cannot carry over", async () => {
    const { rerender } = setup();
    await press("Sell");
    await enter(shares(), "2");
    await enter(price(), "200");

    rerender({ company: { ...company, id: "crst", name: "Crest" } });

    expect(screen.getByRole("heading", { name: "Trade Crest" })).toBeInTheDocument();
    expect(shares()).toHaveValue("");
    expect(price()).toHaveValue("");
    expect(button("Buy")).toHaveAttribute("aria-pressed", "true");
  });

  it("holds the ticket while your last order in this company is saving, saying how long", async () => {
    setup({ saving: 3 });
    await enter(shares(), "2");
    await enter(price(), "90");

    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription(
      "Your last order in Nexora is not saved yet. Wait about 3s.",
    );
  });

  it.each([
    [{ saving: 0 }, "Your last order in Nexora is not saved yet. Saving is delayed."],
    [{ sending: true }, "Your last order in Nexora is still being sent."],
  ])("holds the ticket for %j", async (props, reason) => {
    setup(props);
    await enter(shares(), "2");
    await enter(price(), "90");

    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription(reason);
  });

  it("warns before review of an order that would cross your own, as the server words it", async () => {
    setup({ ownOrders: [own("nexo", "sell", 101, 2), own("nexo", "sell", 99, 1), own("crst", "sell", 50, 1)] });
    await enter(shares(), "2");
    await enter(price(), "100");

    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription(
      "This would cross your own order at ₹99.00 — cancel that one first.",
    );
    await enter(price(), "98");
    expect(review()).toBeEnabled();
  });
});

describe("OrderTicket in a group and under the float cap", () => {
  const alone: GroupState = { onBreak: false, captain: "Bulls", isCaptain: true, members: [], invites: [] };

  it("is shut on a break, saying so, with the fields held", () => {
    setup({ group: { ...alone, onBreak: true } });

    expect(screen.getByText("The market is on a break.")).toBeInTheDocument();
    expect(shares()).toBeDisabled();
    expect(review()).toBeDisabled();
  });

  it("says how far from the recent price a limit order may be", async () => {
    setup();
    expect(price()).toHaveAccessibleDescription("Within 10% of the recent price.");

    await userEvent.click(screen.getByRole("button", { name: /^Market/ }));
    expect(screen.queryByText("Within 10% of the recent price.")).not.toBeInTheDocument();
  });

  it("is shut while the round is paused, saying so, with the fields held", () => {
    setup({ roundPhase: "paused" });

    expect(screen.getByText("Trading is paused by the organizers.")).toBeInTheDocument();
    expect(shares()).toBeDisabled();
    expect(review()).toBeDisabled();
  });

  it("is open to a member of a group who is not the captain", async () => {
    setup({ group: { ...alone, captain: "Lions", isCaptain: false } });
    await enter(shares(), "1");
    await enter(price(), "100");

    expect(review()).toBeEnabled();
  });

  it("trades for a captain off a break", async () => {
    setup({ group: alone });
    await enter(shares(), "1");
    await enter(price(), "100");

    expect(review()).toBeEnabled();
  });

  it("blocks a buy past the room under the float cap with the server's message, but not a sell", async () => {
    const capped = { ...portfolio, availableCash: 100000, risk: { ...portfolio.risk, buyRoom: { nexo: 3 } } };
    setup({ portfolio: capped });
    await enter(shares(), "4");
    await enter(price(), "100");

    expect(review()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("3");

    await press("Sell");
    await enter(shares(), "4");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });


  it("refuses a short sale in the locked words while short selling is locked, margin on or off", async () => {
    const locked = lockedMessage("shorting", 3);
    const { rerender } = setup({ shortLocked: locked });
    await press("Sell");
    await enter(price(), "100");
    await enter(shares(), "6");
    expect(screen.getByRole("alert")).toHaveTextContent(shortLockedSellMessage(5));
    // The free count is in the refusal, so it is not repeated beside it.
    expect(screen.queryByText("You can sell up to 5 shares.")).not.toBeInTheDocument();
    expect(review()).toBeDisabled();

    rerender({
      shortLocked: locked,
      portfolio: { ...portfolio, risk: { ...portfolio.risk, marginOn: true, shortAllowance: 5000 } },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(shortLockedSellMessage(5));
    expect(screen.queryByText("Short sale")).not.toBeInTheDocument();
    expect(screen.queryByText(/You can short about/)).not.toBeInTheDocument();
    expect(review()).toBeDisabled();
  });

  it("leaves a sell of shares held alone while short selling is locked", async () => {
    setup({ shortLocked: lockedMessage("shorting", 3) });
    await press("Sell");
    await enter(price(), "100");
    await enter(shares(), "5");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(review()).toBeEnabled();
  });
});

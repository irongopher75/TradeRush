import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Company, Order, PortfolioSnapshot } from "@trade-rush/shared";
import { useSocket } from "../../hooks/useSocket";
import { applyBook, patchMarket, resetMarket, type MarketState } from "../../store/marketStore";
import { ParticipantView } from "./ParticipantView";

vi.mock("../../hooks/useSocket", () => ({ useSocket: vi.fn() }));

const actions = { submit: vi.fn(), cancel: vi.fn(), reloadCompanies: vi.fn() };
const company = (id: string, name: string, openingPrice: number): Company => ({
  id,
  name,
  openingPrice,
  symbol: id.toUpperCase(),
  sector: "Technology",
  risk: "high",
  profile: `${name} profile.`,
});
const companies = [company("nexo", "Nexora", 200), company("crst", "Crest", 90)];
const portfolio: PortfolioSnapshot = {
  id: "me",
  cash: 80000,
  availableCash: 79000,
  holdings: { nexo: 20, crst: 0 },
  availableHoldings: { nexo: 20 },
  averageCost: { nexo: 150, crst: 0 },
  debt: 0,
};
const resting: Order = {
  id: "o1",
  entityId: "me",
  stockId: "crst",
  side: "buy",
  type: "limit",
  price: 80,
  quantity: 5,
  filledQuantity: 0,
  status: "open",
  createdAt: 0,
};
const live: Partial<MarketState> = {
  connected: true,
  tradingOpen: true,
  companies,
  portfolio,
  openOrders: [],
  trades: { nexo: [], crst: [] },
};

function setup(state: Partial<MarketState> = live) {
  patchMarket(state);
  return render(
    <ParticipantView session={{ token: "t1", teamName: "Bulls", role: "participant" }} />,
  );
}
const update = (state: Partial<MarketState>) => act(() => patchMarket(state));
const companyRow = (name: string) =>
  within(screen.getByRole("region", { name: "Companies" })).getByRole("button", {
    name: new RegExp(name),
  });
const heading = (name: string) => screen.getByRole("heading", { name });
const review = () => screen.getByRole("button", { name: "Review order" });
const scrollTo = vi.fn();

beforeEach(() => {
  resetMarket();
  vi.clearAllMocks();
  vi.mocked(useSocket).mockReturnValue(actions);
  vi.stubGlobal("scrollTo", scrollTo);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ParticipantView", () => {
  it("connects with the token and heads each region", () => {
    setup();

    expect(useSocket).toHaveBeenCalledWith("t1");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Companies",
      "Nexora",
      "Trade Nexora",
      "My shares",
      "Open orders",
    ]);
  });

  it("shows holdings at the last price, leaving out what is no longer held", () => {
    setup();
    const shares = screen.getByRole("region", { name: "My shares" });

    expect(within(shares).getByRole("row", { name: /Nexora/ })).toHaveTextContent("+₹1,000.00");
    expect(within(shares).queryByRole("row", { name: /Crest/ })).not.toBeInTheDocument();
  });

  it("changes the ladder and ticket to the selected company", async () => {
    setup();
    act(() => applyBook({ stockId: "crst", asks: [{ price: 91, quantity: 4 }], bids: [] }));

    await userEvent.click(companyRow("Crest"));

    expect(heading("Crest")).toBeInTheDocument();
    expect(heading("Trade Crest")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Nexora" })).not.toBeInTheDocument();
    expect(screen.getByRole("rowgroup", { name: "Sell offers" })).toHaveTextContent("₹91.00");
  });

  it("on a phone, moves to the company's heading at the top, and back to its row", async () => {
    const { container } = setup();
    const page = container.querySelector("main")!;
    expect(page).toHaveAttribute("data-detail", "false");

    await userEvent.click(companyRow("Crest"));

    expect(page).toHaveAttribute("data-detail", "true");
    expect(heading("Crest")).toHaveFocus();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);

    await userEvent.click(screen.getByRole("button", { name: "Back to companies" }));

    expect(page).toHaveAttribute("data-detail", "false");
    expect(companyRow("Crest")).toHaveFocus();
  });

  it("leaves focus and scroll alone where there is no back button to show", async () => {
    setup();
    // As the stylesheet does from 900px.
    screen.getByRole("button", { name: "Back to companies" }).parentElement!.style.display = "none";

    await userEvent.click(companyRow("Crest"));

    expect(companyRow("Crest")).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps the company on screen once the ticket is in use, whatever the width", async () => {
    const { container } = setup();

    await userEvent.type(screen.getByLabelText("Shares"), "1");

    expect(container.querySelector("main")).toHaveAttribute("data-detail", "true");
  });

  it("says the connection is lost, dims the figures and stops ordering", async () => {
    setup();
    await userEvent.type(screen.getByLabelText("Shares"), "1");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "100");
    expect(screen.queryByText(/Connection lost/)).not.toBeInTheDocument();
    expect(review()).toBeEnabled();

    update({ connected: false });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Connection lost. Prices are not live. Reconnecting.",
    );
    expect(review()).toBeDisabled();
    for (const name of ["Companies", "My shares", "Open orders"]) {
      expect(screen.getByRole("region", { name }).closest("[data-live]")).toHaveAttribute(
        "data-live",
        "false",
      );
    }
  });

  it("does not call the first connection lost before it is made", () => {
    setup({});
    expect(screen.queryByText(/Connection lost/)).not.toBeInTheDocument();
  });

  it("shows prices and holdings before the market opens, with the ticket shut", () => {
    setup({ ...live, tradingOpen: false });

    expect(companyRow("Nexora")).toHaveTextContent("₹200.00");
    expect(screen.getByRole("region", { name: "My shares" })).toHaveTextContent("₹4,000.00");
    expect(screen.getByText("Trading has not started yet.")).toBeInTheDocument();
    expect(screen.getByLabelText("Shares")).toBeDisabled();
    expect(review()).toBeDisabled();
  });

  it("holds every region's place while loading", () => {
    setup({});

    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Companies",
      "Offers",
      "Trade",
      "My shares",
      "Open orders",
    ]);
    expect(screen.queryByRole("button", { name: "Review order" })).not.toBeInTheDocument();
  });

  it("shows no figure worked out from a price not yet received, then flashes nothing", () => {
    const { container } = setup({ ...live, trades: { nexo: [] } });
    const value = () => screen.getByText("Portfolio value").parentElement!;
    const shares = screen.getByRole("region", { name: "My shares" });

    expect(companyRow("Nexora")).toHaveTextContent("₹200.00");
    expect(companyRow("Crest")).not.toHaveTextContent("₹90.00");
    expect(value()).not.toHaveTextContent("₹");
    expect(shares).not.toHaveTextContent("₹");

    update({ trades: { nexo: [], crst: [] } });

    expect(companyRow("Crest")).toHaveTextContent("₹90.00");
    expect(value()).toHaveTextContent("₹84,000.00");
    expect(shares).toHaveTextContent("₹4,000.00");
    expect(container.querySelector("[data-flash]")).toBeNull();
  });

  it("offers another try inside the company list when the companies fail to load", async () => {
    setup({ error: "Cannot reach the server. Check your connection." });
    const list = screen.getByRole("region", { name: "Companies" });

    await userEvent.click(within(list).getByRole("button", { name: "Try again" }));

    expect(actions.reloadCompanies).toHaveBeenCalledTimes(1);
  });

  it("cancels an open order by its id and company", async () => {
    actions.cancel.mockReturnValue(new Promise(() => {}));
    setup({ ...live, openOrders: [resting] });

    await userEvent.click(screen.getByRole("button", { name: /^Cancel buy order for Crest/ }));

    expect(actions.cancel).toHaveBeenCalledWith({ stockId: "crst", orderId: "o1" });
  });

  it("keeps one confirm step, on the order's company, while it is sending", async () => {
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    actions.submit.mockReturnValue(new Promise(() => {}));
    const { container } = setup();
    await userEvent.click(companyRow("Crest"));
    await userEvent.type(screen.getByLabelText("Shares"), "2");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    await userEvent.click(review());
    clock += 500;

    const dialog = screen.getByRole("dialog", { name: "Buy Crest" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Buy 2 shares" }));
    expect(actions.submit).toHaveBeenCalledWith({
      stockId: "crst",
      side: "buy",
      type: "limit",
      price: 80,
      quantity: 2,
    });

    // What a turned phone or a resized window can reach behind the dialog.
    await userEvent.click(screen.getByRole("button", { name: "Back to companies" }));

    expect(container.querySelectorAll("dialog")).toHaveLength(1);
    expect(container.querySelector("dialog")).toBe(dialog);
  });

  it("estimates a market order from the company's offers, without your own", async () => {
    setup({ ...live, openOrders: [{ ...resting, side: "sell", price: 91, quantity: 4 }] });
    act(() =>
      applyBook({
        stockId: "crst",
        asks: [
          { price: 91, quantity: 4 },
          { price: 95, quantity: 10 },
        ],
        bids: [],
      }),
    );
    await userEvent.click(companyRow("Crest"));
    await userEvent.click(screen.getByRole("button", { name: /^Market/ }));
    await userEvent.type(screen.getByLabelText("Shares"), "2");
    await userEvent.click(review());

    expect(screen.getByRole("dialog")).toHaveTextContent("₹190.00");
  });
});

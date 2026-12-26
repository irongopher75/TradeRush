import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED_MESSAGE, type Company, FeedItem, GroupState, Order, PortfolioSnapshot, Session } from "@trade-rush/shared";
import { useSocket } from "../../hooks/useSocket";
import { applyRound, resetRound } from "../../store/roundStore";
import { addItem, feedStore, resetFeed, setRecent } from "../../store/feedStore";
import { stubIntersection } from "../../test/intersection";
import {
  addMarginCalls,
  applyBook,
  applyGroup,
  applyHalt,
  marketStore,
  patchMarket,
  resetMarket,
  type MarketState,
} from "../../store/marketStore";
import { sessionStore } from "../../store/sessionStore";
import { ParticipantView } from "./ParticipantView";

vi.mock("../../hooks/useSocket", () => ({ useSocket: vi.fn() }));

const actions = {
  submit: vi.fn(),
  cancel: vi.fn(),
  borrow: vi.fn(),
  repay: vi.fn(),
  reloadCompanies: vi.fn(),
};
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

const session: Session = { token: "t1", teamName: "Bulls", role: "participant" };

function setup(state: Partial<MarketState> = live) {
  patchMarket(state);
  sessionStore.set(() => session);
  return render(<ParticipantView session={session} />);
}
const update = (state: Partial<MarketState>) => act(() => patchMarket(state));
const companyRow = (name: string) =>
  within(screen.getByRole("region", { name: "Companies" })).getByRole("button", {
    name: new RegExp(name),
  });
const heading = (name: string) => screen.getByRole("heading", { name });
const review = () => screen.getByRole("button", { name: "Review order" });
const scrollTo = vi.fn();
const scrollIntoView = vi.fn();
const flash: FeedItem = {
  id: "f1",
  type: "news",
  stockId: "nexo",
  headline: "Nexora wins a state contract",
  postedAt: 0,
};
const strip = () => screen.getByRole("button", { name: /Nexora wins a state contract/ });

/** As the stylesheet does from 900px. */
const widen = () => {
  screen.getByRole("button", { name: "Back to companies" }).parentElement!.style.display = "none";
};
const page = () => document.querySelector("main")!;
const backButton = () => screen.getByRole("button", { name: "Back to companies" });
/** The browser moves through its history a moment after being asked to. */
const traversal = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  await traversal();
  window.history.replaceState(null, "");
  resetMarket();
  resetFeed();
  resetRound();
  vi.clearAllMocks();
  vi.mocked(useSocket).mockReturnValue(actions);
  vi.stubGlobal("scrollTo", scrollTo);
  stubIntersection();
  Element.prototype.scrollIntoView = scrollIntoView;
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
      "News",
      "Nexora",
      "My shares",
      "Open orders",
      "Bank",
      "Your group",
      "Trade Nexora",
      "Order book",
    ]);
  });

  it("shows the portfolio value net of the debt, with a short counted as owed", () => {
    setup({
      ...live,
      portfolio: { ...portfolio, debt: 5000, holdings: { nexo: 20, crst: -10 } },
    });
    // 80,000 cash + 20 x 200 - 10 x 90 - 5,000 debt.
    expect(screen.getByRole("banner")).toHaveTextContent("₹78,100.00");
  });

  it("does not call merging a gain: a member's header shows its own share of the group", () => {
    setup({
      ...live,
      portfolio: { ...portfolio, cash: 500_700, holdings: {} },
      group: {
        onBreak: true,
        captain: "Lions",
        isCaptain: false,
        members: [{ name: "Lions", share: 0.8 }, { name: "Bulls", share: 0.2 }],
        invites: [],
      },
    });
    const header = screen.getByRole("banner");
    expect(header).toHaveTextContent("₹1,00,140.00");
    expect(header).toHaveTextContent("+₹140.00 (+0.14%)");
    expect(header).toHaveTextContent("20.00% of the group's ₹5,00,700.00");
  });

  it("disables the ticket of a halted company only, and opens it again when the halt ends", async () => {
    setup();
    act(() =>
      applyHalt({
        stockId: "nexo",
        halt: { stockId: "nexo", until: Date.now() + 45_000, reason: "breaker" },
        serverNow: Date.now(),
      }),
    );
    expect(screen.getByText("Trading in Nexora is halted. It resumes in 0:45.")).toBeVisible();
    expect(screen.getByLabelText("Shares")).toBeDisabled();
    expect(companyRow("Nexora")).toHaveTextContent("Halted until");

    await userEvent.click(companyRow("Crest"));
    expect(screen.getByLabelText("Shares")).toBeEnabled();
    expect(screen.queryByText(/is halted/)).not.toBeInTheDocument();

    await userEvent.click(companyRow("Nexora"));
    act(() => applyHalt({ stockId: "nexo", halt: null, serverNow: Date.now() }));
    expect(screen.getByLabelText("Shares")).toBeEnabled();
    expect(companyRow("Nexora")).not.toHaveTextContent("Halted");
  });

  it("shows a margin call notice under the header until it is dismissed", async () => {
    setup();
    act(() =>
      addMarginCalls([
        {
          id: "n1",
          at: 1,
          repaid: 2160,
          sold: [{ stockId: "nexo", quantity: 12, amount: 2160 }],
          covered: [],
          ratioBefore: 1.41,
          ratioAfter: 1.76,
          finished: true,
        },
      ]),
    );
    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent("Margin call: sold 12 Nexora for ₹2,160.00, repaid ₹2,160.00.");
    expect(screen.getByRole("banner").nextElementSibling).toContainElement(notice);

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(marketStore.get().dismissedCalls).toEqual(["n1"]);
  });

  it("borrows through the bank card", async () => {
    actions.borrow.mockResolvedValue({ ok: true, amount: 500 });
    setup({ ...live, portfolio: { ...portfolio, risk: { ...portfolio.risk, marginOn: true, borrowable: 100000 } } });
    await userEvent.type(screen.getByLabelText("Amount"), "500");
    await userEvent.click(screen.getByRole("button", { name: "Borrow" }));
    expect(actions.borrow).toHaveBeenCalledWith(500);
    expect(screen.getByText("Borrowed ₹500.00.")).toBeInTheDocument();
  });

  it("values shares at the average price, so one share traded high does not make anyone rich", () => {
    const high = { id: "t1", stockId: "nexo", buyOrderId: "b", sellOrderId: "s", price: 220, quantity: 1, executedAt: 0 };
    setup({ ...live, trades: { nexo: [high], crst: [] } });

    // The ticker follows the trade. The 20 shares held are worth 20 x 200.20.
    expect(companyRow("Nexora")).toHaveTextContent("₹220.00");
    expect(screen.getByRole("banner")).toHaveTextContent("₹84,004.00");
    expect(screen.getByRole("region", { name: "My shares" })).toHaveTextContent("₹4,004.00");
  });

  it("looks further back at the closing bell, as the final standings do", () => {
    const trade = (price: number, executedAt: number) => ({ id: `${price}`, stockId: "nexo", buyOrderId: "b", sellOrderId: "s", price, quantity: 100, executedAt });
    setup({ ...live, trades: { nexo: [trade(180, 0), trade(200, 150_000)], crst: [] } });
    expect(screen.getByRole("banner")).toHaveTextContent("₹84,000.00");

    act(() => applyRound({ phase: "ended", label: "Closing bell", remainingMs: 0, session: 3, unlocked: [] }));
    expect(screen.getByRole("region", { name: "My shares" })).toHaveTextContent("₹3,800.00");
  });

  it("shows holdings with their gain, leaving out what is no longer held", () => {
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

  it("charts the selected company's trades, and the indicator toggle leaves the store alone", async () => {
    const trade = (stockId: string, price: number) => ({
      id: `${stockId}-${price}`,
      stockId,
      buyOrderId: "b",
      sellOrderId: "s",
      price,
      quantity: 1,
      executedAt: 0,
    });
    setup({ ...live, trades: { nexo: [trade("nexo", 201)], crst: [trade("crst", 92)] } });
    const chart = () => screen.getByRole("img", { name: /^Price of/ });

    expect(chart()).toHaveAccessibleName(/Price of Nexora.*closing at ₹201\.00/);
    await userEvent.click(companyRow("Crest"));
    expect(chart()).toHaveAccessibleName(/Price of Crest.*closing at ₹92\.00/);

    const before = marketStore.get();
    await userEvent.click(screen.getByRole("button", { name: "Averages and volume" }));
    await userEvent.click(screen.getByRole("button", { name: "Averages and volume" }));
    expect(marketStore.get()).toBe(before);
  });

  it("on a phone, moves to the company's heading at the top, and back to its row", async () => {
    setup();
    expect(page()).toHaveAttribute("data-detail", "false");

    await userEvent.click(companyRow("Crest"));

    expect(page()).toHaveAttribute("data-detail", "true");
    expect(heading("Crest")).toHaveFocus();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);

    await userEvent.click(backButton());

    await waitFor(() => expect(page()).toHaveAttribute("data-detail", "false"));
    expect(companyRow("Crest")).toHaveFocus();
  });

  it("on a phone, adds one history entry, which the browser's own Back leaves", async () => {
    const pushed = vi.spyOn(window.history, "pushState");
    setup();

    await userEvent.click(companyRow("Crest"));
    expect(pushed).toHaveBeenCalledTimes(1);
    act(() => window.history.back());

    await waitFor(() => expect(page()).toHaveAttribute("data-detail", "false"));
    expect(companyRow("Crest")).toHaveFocus();
    expect(window.history.state).toBeNull();

    act(() => window.history.forward());
    await waitFor(() => expect(page()).toHaveAttribute("data-detail", "true"));
    expect(heading("Crest")).toBeInTheDocument();
  });

  it("goes back once however fast the Back button is tapped", async () => {
    setup();
    await userEvent.click(companyRow("Crest"));
    const back = vi.spyOn(window.history, "back");

    await userEvent.dblClick(backButton());

    expect(back).toHaveBeenCalledTimes(1);
  });

  it("opens on the company again when the page is reloaded on its entry", () => {
    window.history.replaceState({ company: "crst" }, "");

    setup();

    expect(page()).toHaveAttribute("data-detail", "true");
    expect(heading("Crest")).toBeInTheDocument();
  });

  it("takes its history entry with it on logging out, and only then", async () => {
    const { unmount } = setup();
    await userEvent.click(companyRow("Crest"));
    const back = vi.spyOn(window.history, "back");

    act(() => sessionStore.set(() => null));
    unmount();

    expect(back).toHaveBeenCalledTimes(1);
    await traversal();
    expect(window.history.state).toBeNull();
  });

  it("leaves history alone when it goes without a logout", async () => {
    const { unmount } = setup();
    await userEvent.click(companyRow("Crest"));
    const back = vi.spyOn(window.history, "back");

    unmount();

    expect(back).not.toHaveBeenCalled();
  });

  it("leaves focus and scroll alone where there is no back button to show", async () => {
    const pushed = vi.spyOn(window.history, "pushState");
    setup();
    widen();

    await userEvent.click(companyRow("Crest"));
    await userEvent.click(companyRow("Nexora"));

    expect(companyRow("Nexora")).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(pushed).not.toHaveBeenCalled();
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

  it("warns that it is still connecting once that takes too long", () => {
    vi.useFakeTimers();
    try {
      setup({});
      act(() => void vi.advanceTimersByTime(2999));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      act(() => void vi.advanceTimersByTime(1));
      expect(screen.getByRole("alert")).toHaveTextContent("Connecting. Prices are not live yet.");

      update({ connected: true, tradingOpen: true });
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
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
      "News",
      "Price chart",
      "My shares",
      "Open orders",
      "Bank",
      "Your group",
      "Trade",
      "Order book",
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

    expect(screen.getByRole("region", { name: "My shares" })).toHaveTextContent(
      "the companies did not load",
    );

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

  it("keeps a refusal that arrives after the confirm step was closed, until dismissed", async () => {
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    let answer!: (result: { ok: false; error: string }) => void;
    actions.submit.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    setup();
    await userEvent.click(companyRow("Crest"));
    await userEvent.type(screen.getByLabelText("Shares"), "2");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    await userEvent.click(review());
    clock += 500;
    const dialog = screen.getByRole("dialog", { name: "Buy Crest" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Buy 2 shares" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await act(async () => answer({ ok: false, error: "You cannot afford this order." }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your order to buy 2 shares of Crest: You cannot afford this order.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("holds the company's ticket while an order closed unanswered is still being sent", async () => {
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    actions.submit.mockReturnValue(new Promise(() => {}));
    setup();
    await userEvent.type(screen.getByLabelText("Shares"), "2");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    await userEvent.click(review());
    clock += 500;
    await userEvent.click(screen.getByRole("button", { name: "Buy 2 shares" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    // As useSocket marks it while the answer is awaited.
    await update({ sending: { nexo: 1 } });

    expect(review()).toBeDisabled();
    expect(review()).toHaveAccessibleDescription("Your last order in Nexora is still being sent.");
    await userEvent.click(companyRow("Crest"));
    await userEvent.type(screen.getByLabelText("Shares"), "2");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    expect(review()).toBeEnabled();
  });

  it("leaves a refusal to the confirm step while it is still open", async () => {
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    actions.submit.mockResolvedValue({ ok: false, error: "You cannot afford this order." });
    setup();
    await userEvent.type(screen.getByLabelText("Shares"), "2");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    await userEvent.click(review());
    clock += 500;
    await userEvent.click(screen.getByRole("button", { name: "Buy 2 shares" }));

    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
      "You cannot afford this order.",
    );
  });

  it("holds a stock still saving after 400ms, leaving the others usable, until it is saved", async () => {
    setup({ ...live, openOrders: [resting] });
    const cancelCrest = () => screen.getByRole("button", { name: /^Cancel buy order for Crest/ });
    await update({ portfolio: { ...portfolio, saving: { crst: 3000 } } });
    expect(cancelCrest()).toBeEnabled();

    await waitFor(() => expect(cancelCrest()).toHaveAttribute("aria-disabled", "true"), { timeout: 1000 });
    await userEvent.type(screen.getByLabelText("Shares"), "1");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    expect(review()).toBeEnabled();
    await userEvent.click(companyRow("Crest"));
    await userEvent.type(screen.getByLabelText("Shares"), "1");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "80");
    expect(review()).toHaveAccessibleDescription(/^Your last order in Crest is not saved yet\. Wait about \ds\.$/);

    await update({ portfolio: { ...portfolio, saving: {} } });
    expect(cancelCrest()).not.toHaveAttribute("aria-disabled");
    expect(review()).toBeEnabled();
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

  /** The "Loading" each part of the page reads out, and any placeholder that would add to it. */
  function spoken(container: HTMLElement) {
    return {
      loading: [...container.querySelectorAll("[data-sr-only]")].filter(
        (element) => element.textContent === "Loading",
      ).length,
      heard: container.querySelectorAll("[data-placeholder]:not([aria-hidden])").length,
    };
  }

  it("reads out one Loading for each part still loading", () => {
    // Header, companies, news, bank, my shares and open orders. Offers and ticket explain themselves.
    expect(spoken(setup({}).container)).toEqual({ loading: 7, heard: 0 });
  });

  it("reads out one Loading in the offers and the ticket too", () => {
    const { container } = setup({ companies });

    // As above, with the offers, the ticket and the price chart now there to load.
    expect(spoken(container)).toEqual({ loading: 10, heard: 0 });
  });

  it("announces trading opening, but not that it was already open", () => {
    setup({ ...live, tradingOpen: false });
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    update({ tradingOpen: true });

    expect(status).toHaveTextContent("Trading is open. You can place orders now.");
  });

  it("announces trading only once the round starts, when the market opened before it", () => {
    setup({ ...live, tradingOpen: false });
    const heard = () => screen.queryByText("Trading is open. You can place orders now.");

    act(() => applyRound({ phase: "waiting", label: "", remainingMs: 0, session: null, unlocked: [] }));
    update({ tradingOpen: true });
    expect(heard()).not.toBeInTheDocument();

    act(() => applyRound({ phase: "running", label: "Session 1, block 1", remainingMs: 65_000, session: 1, unlocked: [] }));
    expect(heard()).toBeInTheDocument();
  });

  it("says nothing of an opening that happened before the page loaded", () => {
    setup();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("moves to the ticket's heading if the confirm step leaves the focus nowhere", async () => {
    setup();
    await userEvent.type(screen.getByLabelText("Shares"), "1");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "100");
    await userEvent.click(review());

    await userEvent.click(screen.getByRole("button", { name: "Go back" }));

    expect(heading("Trade Nexora")).toHaveFocus();
  });

  describe("groups and breaks", () => {
    const group = (patch: Partial<GroupState> = {}): GroupState => ({
      onBreak: false,
      captain: "Bulls",
      isCaptain: true,
      members: [],
      invites: [],
      ...patch,
    });

    it("says nothing about a break, and the ticket trades, until the server says so", () => {
      setup();

      expect(screen.queryByText("The market is on a break.")).not.toBeInTheDocument();
      expect(heading("Your group")).toBeInTheDocument();
    });

    it("shows the break banner and holds the ticket with the reason", async () => {
      setup();
      act(() => applyGroup(group({ onBreak: true })));

      expect(screen.getAllByText(/The market is on a break\./)).toHaveLength(2);
      expect(screen.getByLabelText("Shares")).toBeDisabled();
      expect(review()).toBeDisabled();
    });

    it("lets a member of a group trade and use the Bank", () => {
      setup({
        ...live,
        portfolio: { ...portfolio, debt: 100, risk: { ...portfolio.risk, marginOn: true, borrowable: 500 } },
      });
      act(() =>
        applyGroup(group({ captain: "Lions", isCaptain: false, members: [{ name: "Lions", share: 1 }] })),
      );

      expect(screen.queryByText(/^Only Lions can/)).not.toBeInTheDocument();
      expect(screen.getByLabelText("Shares")).toBeEnabled();
      expect(screen.getByRole("button", { name: "Repay" })).toHaveAccessibleDescription("Enter an amount.");
    });
  });

  describe("news", () => {
    it("puts the strip between the header and the floor, and the card under the companies", () => {
      setup();
      act(() => setRecent([flash]));

      const header = screen.getByRole("banner");
      // The header shares a holder with the margin call notices that hang from it.
      expect(header.parentElement!.nextElementSibling).toContainElement(strip());
      const companiesCard = screen.getByRole("region", { name: "Companies" });
      const news = screen.getByRole("region", { name: "News" });
      expect(companiesCard.compareDocumentPosition(news)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(news.compareDocumentPosition(screen.getByRole("region", { name: "My shares" }))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it("shows the latest item and the unread count in the strip", () => {
      setup();
      act(() => setRecent([]));
      act(() => addItem(flash));

      expect(strip()).toHaveTextContent("1 new");
      expect(feedStore.get().unread).toBe(1);
    });

    it("on a wide screen, moves to the News card's heading from the strip", async () => {
      setup();
      widen();
      act(() => setRecent([flash]));

      await userEvent.click(strip());

      expect(heading("News")).toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalled();
      expect(window.history.state).toBeNull();
    });

    it("on a phone showing a company, returns to the list first, then moves to the News card", async () => {
      setup();
      act(() => setRecent([flash]));
      await userEvent.click(companyRow("Crest"));
      expect(page()).toHaveAttribute("data-detail", "true");

      await userEvent.click(strip());

      await waitFor(() => expect(page()).toHaveAttribute("data-detail", "false"));
      // A frame later, once the browser has put the list's scroll back.
      await waitFor(() => expect(heading("News")).toHaveFocus());
      expect(scrollIntoView).toHaveBeenCalled();
      expect(window.history.state).toBeNull();
    });

    it("on a phone on the list, moves straight to the News card", async () => {
      setup();
      act(() => setRecent([flash]));

      await userEvent.click(strip());

      expect(heading("News")).toHaveFocus();
      expect(page()).toHaveAttribute("data-detail", "false");
    });
  });
});

describe("ParticipantView round", () => {
  beforeEach(() => {
    resetMarket();
    resetFeed();
    resetRound();
    vi.mocked(useSocket).mockReturnValue(actions);
  });

  it("counts down the round in the header and passes the locks to the bank and the ticket", async () => {
    setup();
    const header = screen.getByRole("banner");
    expect(header).not.toHaveTextContent("Session");

    act(() =>
      applyRound({ phase: "running", label: "Session 1, block 1", remainingMs: 65_000, session: 1, unlocked: [] }),
    );
    expect(header).toHaveTextContent("Session 1, block 1");
    expect(header).toHaveTextContent("1:05");
    expect(screen.getByText("Loans are not available until Session 3.")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Sell" }));
    await userEvent.type(screen.getByLabelText("Shares"), "21");
    await userEvent.type(screen.getByLabelText("Price per share (₹)"), "200");
    expect(screen.getByRole("alert")).toHaveTextContent("Selling more would be short selling, which opens in Session 3.");
  });

  it("while the round is paused, says so and shuts the ticket", () => {
    setup();

    act(() => applyRound({ phase: "paused", label: "Session 1, block 1", remainingMs: 65_000, session: 1, unlocked: [] }));

    expect(screen.getAllByRole("status").some((node) => node.textContent?.startsWith("Trading is paused by the organizers."))).toBe(true);
    expect(screen.getByRole("button", { name: "Review order" })).toBeDisabled();
  });

  it("on a break before mergers open, does not invite merging", () => {
    setup();
    const onBreak = { captain: null, isCaptain: false, members: [], invites: [], onBreak: true } as unknown as GroupState;

    act(() => {
      applyGroup(onBreak);
      applyRound({ phase: "running", label: "Session 1, break 1", remainingMs: 65_000, session: 1, unlocked: [] });
    });
    expect(screen.queryByText(/merge into groups/)).not.toBeInTheDocument();

    act(() => applyRound({ phase: "running", label: "Session 3, break 1", remainingMs: 65_000, session: 3, unlocked: ["mergers"] }));
    expect(screen.getByText(/merge into groups/)).toBeInTheDocument();
  });

  it("after the closing bell, says the market has closed and stops inviting merges", () => {
    setup();

    act(() => {
      applyGroup({ captain: null, isCaptain: false, members: [], invites: [], onBreak: true } as unknown as GroupState);
      applyRound({ phase: "ended", label: "Closing bell", remainingMs: 0, session: 3, unlocked: [] });
    });

    expect(screen.queryByText(/merge into groups/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("status").some((node) => node.textContent?.startsWith(CLOSED_MESSAGE))).toBe(true);
    expect(within(screen.getByRole("region", { name: "Bank" })).getByText(CLOSED_MESSAGE)).toBeVisible();
  });
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, describe, expect, it, vi } from "vitest";
import { lockedMessage, shortLockedSellMessage } from "@trade-rush/shared";
import type {
  BookSnapshot,
  Company,
  GroupState,
  Order,
  PortfolioSnapshot,
  SubmitOrderPayload,
} from "@trade-rush/shared";
import type { OrderResult } from "../../lib/socketClient";
import { ConfirmOrder, type ConfirmOrderProps } from "./ConfirmOrder";

const company: Company = {
  id: "nexo",
  symbol: "NEXO",
  name: "Nexora",
  sector: "Technology",
  risk: "high",
  profile: "Builds cloud software for businesses.",
  openingPrice: 200,
};
const crest: Company = { ...company, id: "crst", symbol: "CRST", name: "Crest" };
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
const offers = (ask: number, bid = 95, quantity = 10): BookSnapshot => ({
  stockId: "nexo",
  asks: [{ price: ask, quantity }],
  bids: [{ price: bid, quantity }],
});
const marketBuy: SubmitOrderPayload = {
  stockId: "nexo",
  side: "buy",
  type: "market",
  quantity: 2,
};
const limitBuy: SubmitOrderPayload = { ...marketBuy, type: "limit", price: 100 };
const limitSell: SubmitOrderPayload = { ...limitBuy, side: "sell" };
const placed = (draft: SubmitOrderPayload, filledQuantity: number): Order => ({
  ...draft,
  id: "o1",
  entityId: "me",
  filledQuantity,
  status: "open",
  createdAt: 0,
});
const never = () => new Promise<OrderResult>(() => {});

const onClose = vi.fn();
let clock = 0;
const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
afterAll(() => now.mockRestore());

/** Renders, then lets long enough pass for a click to count, unless `wait` says otherwise. */
function setup(props: Partial<ConfirmOrderProps> = {}, wait = 500) {
  onClose.mockReset();
  const onSubmit = vi.fn<ConfirmOrderProps["onSubmit"]>(props.onSubmit ?? never);
  const all: ConfirmOrderProps = {
    draft: marketBuy,
    company,
    book: offers(100),
    mark: 100,
    ownOrders: [],
    portfolio,
    connected: true,
    onClose,
    ...props,
    onSubmit,
  };
  const view = render(<ConfirmOrder {...all} />);
  clock += wait;
  return {
    onSubmit,
    unmount: view.unmount,
    rerender: (next: Partial<ConfirmOrderProps>) =>
      view.rerender(<ConfirmOrder {...all} {...next} />),
  };
}

const confirm = () => screen.getByRole("button", { name: /^(buy|sell)/i });
const send = () => userEvent.click(confirm());
/** The text of the figure under this label. */
const figure = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

/** What a browser does with Escape: each step happens unless the one before was stopped. */
async function pressEscape() {
  const dialog = screen.getByRole<HTMLDialogElement>("dialog");
  await act(async () => {
    if (!fireEvent.keyDown(dialog, { key: "Escape" })) return;
    if (!fireEvent(dialog, new Event("cancel", { cancelable: true }))) return;
    dialog.close();
  });
}

describe("ConfirmOrder", () => {
  it("says Short sale when a sell goes past the free shares with margin trading on, and only then", () => {
    const margin = { ...portfolio, risk: { ...portfolio.risk, marginOn: true, shortAllowance: 50000 } };
    const short = setup({ draft: { ...limitSell, quantity: 8 }, portfolio: margin });
    expect(screen.getByText("Short sale")).toBeInTheDocument();
    expect(confirm()).toBeEnabled();
    short.unmount();

    // The draft is read once on opening, so each case opens its own dialog.
    const held = setup({ draft: { ...limitSell, quantity: 5 }, portfolio: margin });
    expect(screen.getByRole("heading", { name: "Sell Nexora" })).toBeInTheDocument();
    expect(screen.queryByText("Short sale")).not.toBeInTheDocument();
    held.unmount();
    // Off, it is refused, not a short sale.
    setup({ draft: { ...limitSell, quantity: 8 }, portfolio });
    expect(screen.queryByText("Short sale")).not.toBeInTheDocument();
  });

  it("opens as a modal dialog that names the company and the order", () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    setup();

    expect(screen.getByRole("dialog", { name: "Buy Nexora" })).toBeInTheDocument();
    expect(showModal).toHaveBeenCalled();
    expect(screen.getByText("2 shares, market order")).toBeInTheDocument();
    expect(confirm()).toHaveAccessibleName("Buy 2 shares");
    // First in the dialog, so a browser focuses it and not the button that spends.
    expect(screen.getAllByRole("button")[0]).toHaveAccessibleName("Go back");
    showModal.mockRestore();
  });

  it("shows cost, cash left and a 10% move on a market buy, all as estimates", () => {
    setup();

    expect(figure("Total cost")).toBe("about ₹200.00");
    expect(figure("Cash left")).toBe("about ₹300.00");
    expect(screen.getByText(/price moves 10%/).textContent).toBe(
      "If the price moves 10%, these shares gain or lose about ₹20.00",
    );
  });

  it("updates the estimate when offers change", () => {
    const { rerender } = setup();
    expect(figure("Total cost")).toBe("about ₹200.00");

    rerender({ book: offers(110) });

    expect(figure("Total cost")).toBe("about ₹220.00");
    expect(figure("Cash left")).toBe("about ₹280.00");
  });

  it("shows the most a limit buy can cost, whatever the offers are", () => {
    setup({ draft: limitBuy, book: offers(80) });

    expect(figure("Total cost")).toBe("at most ₹200.00");
    expect(figure("Cash left")).toBe("at least ₹300.00");
    expect(screen.getByText(/price moves 10%/).textContent).toBe(
      "If the price moves 10%, these shares gain or lose ₹20.00",
    );
  });

  it("keeps money to the paisa", () => {
    setup({
      draft: { ...limitBuy, price: 0.1, quantity: 3 },
      portfolio: { ...portfolio, availableCash: 0.3 },
    });

    expect(figure("Cash left")).toBe("at least ₹0.00");
    expect(confirm()).toBeEnabled();
  });

  it.each([
    ["from no shares", { nexo: 0 }],
    ["past the shares held", { nexo: 1 }],
    ["while already short", { nexo: -10 }],
  ])("shows no average price or profit for a short sale %s", (_, availableHoldings) => {
    setup({ draft: limitSell, portfolio: { ...portfolio, availableHoldings } });
    expect(screen.queryByText("Average price paid")).not.toBeInTheDocument();
    expect(screen.queryByText(/^(Profit|Loss|Profit or loss)$/)).not.toBeInTheDocument();
  });

  it("shows profit against average price on a sell", () => {
    setup({ draft: limitSell });

    // A limit order may sell only some, or none, so the money is conditional.
    expect(screen.queryByText("Money received")).not.toBeInTheDocument();
    expect(figure("If all 2 shares sell")).toBe("at least ₹200.00");
    expect(figure("Average price paid")).toBe("₹90.00");
    expect(figure("Profit")).toBe("at least +₹20.00");
    expect(screen.getByText("+₹20.00")).toHaveAttribute("data-trend", "up");
    expect(confirm()).toHaveAccessibleName("Sell 2 shares");
  });

  it("shows the most a limit sell can lose, named and colored as a loss", () => {
    setup({ draft: { ...limitSell, price: 80 } });

    expect(figure("Loss")).toBe("at most ₹20.00");
    expect(screen.getByText("₹20.00")).toHaveAttribute("data-trend", "down");
  });

  it("words the condition for a single share", () => {
    setup({ draft: { ...limitSell, quantity: 1 } });
    expect(figure("If the share sells")).toBe("at least ₹100.00");
  });

  it("estimates a market sell from the buy offers", () => {
    setup({ draft: { ...marketBuy, side: "sell" } });

    expect(figure("Money received")).toBe("about ₹190.00");
    expect(figure("Profit")).toBe("about +₹10.00");
  });

  it("leaves your own offers out, and only this company's orders", () => {
    const resting = (stockId: string) => placed({ ...limitSell, stockId, quantity: 9 }, 0);
    const { rerender } = setup({ ownOrders: [resting("crst")] });
    expect(figure("Total cost")).toBe("about ₹200.00");

    rerender({ ownOrders: [resting("nexo")] });

    expect(figure("Total cost")).toBe("about ₹100.00");
    expect(
      screen.getByText("Only 1 of 2 shares can trade now. The rest will be cancelled."),
    ).toBeInTheDocument();
  });

  it.each([
    [
      { book: { ...offers(100), asks: [] } },
      "No sell offers yet. Place a limit order to be first.",
    ],
    [{ book: null }, "Loading offers."],
    [{ connected: false }, "You are offline. Ordering is paused until you reconnect."],
    [{ portfolio: null }, "Loading your portfolio."],
  ])("will not send while %j", async (props, reason) => {
    const { onSubmit } = setup(props);

    expect(confirm()).toBeDisabled();
    expect(confirm()).toHaveAccessibleDescription(reason);
    expect(screen.getByText(reason)).toBeVisible();
    await send();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a market order's moving figures out of the alert", async () => {
    const { onSubmit, rerender } = setup({ book: offers(300) });
    const alert = "You do not have enough cash free for this at the current offers.";

    expect(screen.getByRole("alert").textContent).toBe(alert);
    expect(confirm()).toBeDisabled();
    expect(confirm()).toHaveAccessibleDescription(
      `${alert} You need about ₹600.00 and have ₹500.00 free.`,
    );

    rerender({ book: offers(400) });
    expect(screen.getByRole("alert").textContent).toBe(alert);
    expect(screen.getByText("You need about ₹800.00 and have ₹500.00 free.")).toBeVisible();
    await send();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the focus on the pending button, even if the order stops being affordable", async () => {
    const { rerender } = setup();
    await send();

    rerender({ portfolio: { ...portfolio, availableCash: 0 } });

    expect(confirm()).toHaveFocus();
    expect(confirm()).toHaveAttribute("aria-disabled", "true");
  });

  it("will not sell shares that are no longer free", () => {
    const { rerender } = setup({ draft: limitSell });

    rerender({ portfolio: { ...portfolio, availableHoldings: { nexo: 1 } } });

    expect(confirm()).toHaveAccessibleDescription("You can sell up to 1 share.");
    expect(confirm()).toBeDisabled();
  });

  it("sends one order for a double click", async () => {
    const { onSubmit } = setup();

    await userEvent.dblClick(screen.getByRole("button", { name: /^buy/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(marketBuy);
    expect(confirm()).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
  });

  it("sends one order for two clicks that land before the screen updates", () => {
    const { onSubmit } = setup();
    const button = confirm();

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not send on the second tap of a double tap that opened it", () => {
    const { onSubmit } = setup();

    fireEvent.click(confirm(), { detail: 2 });

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not send on a tap landing just as it opens, even one counted as the first", () => {
    const { onSubmit } = setup({}, 499);

    fireEvent.click(confirm(), { detail: 1 });
    expect(onSubmit).not.toHaveBeenCalled();

    clock += 1;
    fireEvent.click(confirm(), { detail: 1 });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("sends the order it opened with, whatever the draft becomes", async () => {
    const { onSubmit, rerender } = setup({ draft: limitBuy });

    rerender({ draft: { ...limitSell, quantity: 9 } });

    expect(confirm()).toHaveAccessibleName("Buy 2 shares");
    await send();
    expect(onSubmit).toHaveBeenCalledWith(limitBuy);
  });

  it("closes, sending nothing, if it is given another company", () => {
    const { onSubmit, rerender } = setup();
    expect(onClose).not.toHaveBeenCalled();

    rerender({ company: crest, book: { ...offers(5), stockId: "crst" } });

    expect(onClose).toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Buy Nexora" })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("stays about its own company once the order has gone", async () => {
    const { rerender } = setup();
    await send();

    rerender({ company: crest, book: null });

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Buy Nexora" })).toBeInTheDocument();
  });

  it("closes on Go back and on Escape", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("stays pending until the answer comes, and can still be closed", async () => {
    setup();
    await send();

    expect(confirm()).toHaveAttribute("aria-busy", "true");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape while sending", async () => {
    setup();
    await send();

    await pressEscape();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes the dialog when it goes away", () => {
    const close = vi.spyOn(HTMLDialogElement.prototype, "close");
    const { unmount } = setup();

    unmount();

    expect(close).toHaveBeenCalled();
    close.mockRestore();
  });

  it.each([
    [marketBuy, 2, "Filled", "Bought 2 shares."],
    [marketBuy, 1, "Partly filled", "Bought 1 of 2. The rest was cancelled."],
    [marketBuy, 0, "Nothing filled", "No shares were bought. The order was cancelled."],
    [
      { ...marketBuy, side: "sell" as const },
      1,
      "Partly filled",
      "Sold 1 of 2. The rest was cancelled.",
    ],
    [limitBuy, 1, "Partly filled", "Bought 1 of 2. The rest is waiting in the market."],
    [
      limitBuy,
      0,
      "Waiting in the market",
      "Your order to buy 2 shares at ₹100.00 each waits until someone accepts your price.",
    ],
    [
      limitSell,
      0,
      "Waiting in the market",
      "Your order to sell 2 shares at ₹100.00 each waits until someone accepts your price.",
    ],
  ])("reports %j with %i filled as %s", async (draft, filled, title, detail) => {
    setup({ draft, onSubmit: async () => ({ ok: true, order: placed(draft, filled) }) });

    await send();

    expect(screen.getByRole("status")).toHaveTextContent(`${title}${detail}`);
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toHaveFocus();
    expect(close).toHaveAccessibleDescription(`${title} ${detail}`);
    // One dialog places at most one order.
    expect(screen.queryByRole("button", { name: /^(buy|sell)/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Total cost")).not.toBeInTheDocument();
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows why an order was refused and offers no second send", async () => {
    const error = "Connection lost. Your order may still go through. Check My shares and Open orders before trying again.";
    setup({ onSubmit: async () => ({ ok: false, error }) });

    await send();

    expect(screen.getByRole("alert")).toHaveTextContent(error);
    expect(screen.queryByRole("button", { name: /^(buy|sell)/i })).not.toBeInTheDocument();
    await pressEscape();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("ConfirmOrder in a group and under the float cap", () => {
  const alone: GroupState = { onBreak: false, captain: "Bulls", isCaptain: true, members: [], invites: [] };

  it("cannot send on a break, and says why", () => {
    setup({ draft: limitBuy, group: { ...alone, onBreak: true } });

    expect(screen.getByRole("alert")).toHaveTextContent("The market is on a break.");
    expect(confirm()).toBeDisabled();
  });

  it("cannot send while the round is paused, and says why", () => {
    setup({ draft: limitBuy, roundPhase: "paused" });

    expect(screen.getByRole("alert")).toHaveTextContent("Trading is paused by the organizers.");
    expect(confirm()).toBeDisabled();
  });

  it("can send for a member of a group who is not the captain", () => {
    setup({ draft: limitBuy, group: { ...alone, captain: "Lions", isCaptain: false } });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(confirm()).toBeEnabled();
  });

  it("cannot send a buy past the float cap", () => {
    const capped = { ...portfolio, availableCash: 100000, risk: { ...portfolio.risk, buyRoom: { nexo: 1 } } };
    setup({ draft: limitBuy, portfolio: capped });

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
  });


  it("shows a short sale refused as locked exactly as the server sent it", async () => {
    const locked = shortLockedSellMessage(5);
    setup({
      draft: { ...limitSell, quantity: 8 },
      portfolio: { ...portfolio, risk: { ...portfolio.risk, marginOn: true, shortAllowance: 5000 } },
      onSubmit: () => Promise.resolve({ ok: false, error: locked }),
    });
    await userEvent.click(screen.getByRole("button", { name: "Sell 8 shares" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(locked);
  });

  it("blocks a short sale that became locked with the step open", () => {
    const locked = lockedMessage("shorting", 3);
    setup({
      draft: { ...limitSell, quantity: 8 },
      portfolio: { ...portfolio, risk: { ...portfolio.risk, marginOn: true, shortAllowance: 5000 } },
      shortLocked: locked,
    });
    expect(screen.getByRole("alert")).toHaveTextContent(shortLockedSellMessage(5));
    expect(screen.queryByText("You can sell up to 5 shares.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sell 8 shares" })).toBeDisabled();
    expect(screen.queryByText("Short sale")).not.toBeInTheDocument();
  });
});

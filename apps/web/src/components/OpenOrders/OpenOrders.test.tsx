import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ORDER_NOT_OPEN, type Company, type Order } from "@trade-rush/shared";
import type { OrderResult } from "../../lib/socketClient";
import { OpenOrders, type OpenOrdersProps } from "./OpenOrders";

const companies = [{ id: "nexo", name: "Nexora" }] as Company[];
const order: Order = {
  id: "o1",
  entityId: "me",
  stockId: "nexo",
  side: "buy",
  type: "limit",
  price: 1200.5,
  quantity: 10,
  filledQuantity: 3,
  status: "partial",
  createdAt: 0,
};
const sale: Order = { ...order, id: "o2", side: "sell", filledQuantity: 0 };
const never = () => new Promise<OrderResult>(() => {});

function setup(props: Partial<OpenOrdersProps> = {}) {
  const onCancel = vi.fn<OpenOrdersProps["onCancel"]>(props.onCancel ?? never);
  const all: OpenOrdersProps = {
    orders: [order, sale],
    companies,
    connected: true,
    ...props,
    onCancel,
  };
  const view = render(<OpenOrders {...all} />);
  return {
    onCancel,
    rerender: (next: Partial<OpenOrdersProps>) => view.rerender(<OpenOrders {...all} {...next} />),
  };
}
const cancelBuy = () =>
  screen.getByRole("button", { name: "Cancel buy order for Nexora at ₹1,200.50" });
const rows = () => screen.getAllByRole("row").slice(1);

describe("OpenOrders", () => {
  it("shows each order's company, side, price and filled shares", () => {
    setup();

    expect(screen.getByRole("region", { name: "Open orders" })).toBeInTheDocument();
    expect(within(rows()[0]!).getByRole("rowheader")).toHaveTextContent("Nexora");
    expect(
      within(rows()[0]!)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["Buy", "₹1,200.50", "3 of 10", "Cancel"]);
    expect(rows()[1]).toHaveTextContent("Sell");
  });

  it("cancels once however often it is pressed, and shows it is pending", async () => {
    const { onCancel } = setup();

    await userEvent.click(cancelBuy());
    await userEvent.click(cancelBuy());

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(order);
    expect(cancelBuy()).toHaveAttribute("aria-busy", "true");
  });

  it("stays pending after the server agrees, until the order leaves the list", async () => {
    setup({ onCancel: () => Promise.resolve({ ok: true, order }) });

    await userEvent.click(cancelBuy());

    expect(cancelBuy()).toHaveAttribute("aria-busy", "true");
  });

  it("shows why a cancel failed in its own row, and clears it on another try", async () => {
    let answer!: (result: OrderResult) => void;
    const { onCancel } = setup({
      onCancel: () => new Promise<OrderResult>((resolve) => (answer = resolve)),
    });

    await userEvent.click(cancelBuy());
    await act(async () => answer({ ok: false, error: "No open order to cancel." }));

    expect(within(rows()[0]!).getByRole("alert")).toHaveTextContent("No open order to cancel.");
    expect(within(rows()[1]!).queryByRole("alert")).not.toBeInTheDocument();
    expect(cancelBuy()).toBeEnabled();

    await userEvent.click(cancelBuy());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  /** Presses Cancel on the buy, drops it from the list, then lets the server's answer arrive. */
  async function failAfterRowLeaves(error: string, left: Order[] = [sale]) {
    let answer!: (result: OrderResult) => void;
    const view = setup({
      onCancel: () => new Promise<OrderResult>((resolve) => (answer = resolve)),
    });
    await userEvent.click(cancelBuy());
    view.rerender({ orders: left });
    await act(async () => answer({ ok: false, error }));
    return view;
  }

  it("still says a cancel failed when the order has already left the list", async () => {
    await failAfterRowLeaves(ORDER_NOT_OPEN);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your buy order for Nexora at ₹1,200.50 was not cancelled: it is no longer open. Check My shares.",
    );
    expect(within(screen.getByRole("table")).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says so above the empty list too, until dismissed", async () => {
    await failAfterRowLeaves(ORDER_NOT_OPEN, []);

    expect(screen.getByRole("alert")).toHaveTextContent("it is no longer open");
    expect(screen.getByText("No open orders.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("No open orders.")).toBeInTheDocument();
  });

  it("does not claim the order is gone when the failure was something else", async () => {
    await failAfterRowLeaves(
      "Connection lost. Check Open orders to see whether it was cancelled.",
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Cancelling your buy order for Nexora at ₹1,200.50: Connection lost. Check Open orders to see whether it was cancelled.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("no longer open");
  });

  it("moves a failure out of the row if the order leaves afterwards", async () => {
    const { rerender } = setup({
      onCancel: () => Promise.resolve({ ok: false, error: ORDER_NOT_OPEN }),
    });
    await userEvent.click(cancelBuy());
    expect(within(rows()[0]!).getByRole("alert")).toHaveTextContent(ORDER_NOT_OPEN);

    rerender({ orders: [sale] });

    expect(screen.getByRole("alert")).toHaveTextContent("was not cancelled");
  });

  it("cannot cancel while offline", () => {
    setup({ connected: false });
    expect(cancelBuy()).toBeDisabled();
  });

  it("holds the company's place until the companies load", () => {
    setup({ orders: [order], companies: [] });
    expect(within(rows()[0]!).getByRole("rowheader")).toHaveTextContent("Loading");
  });

  it("holds its place while loading, without claiming there is nothing", () => {
    setup({ orders: null });

    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("No open orders.")).not.toBeInTheDocument();
  });

  it("says when there are no open orders", () => {
    setup({ orders: [] });

    expect(screen.getByText("No open orders.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  const title = () => screen.getByRole("heading", { name: "Open orders" });

  it.each([
    ["others are left", [sale]],
    ["it was the last", []],
  ])("moves to the heading when a cancelled row goes and %s", async (_, left) => {
    const { rerender } = setup();
    await userEvent.click(cancelBuy());
    expect(cancelBuy()).toHaveFocus();

    rerender({ orders: left });

    expect(title()).toHaveFocus();
  });

  it("leaves the focus alone when a row goes that did not have it", () => {
    const { rerender } = setup();

    rerender({ orders: [sale] });

    expect(document.body).toHaveFocus();
  });

  it("moves to the heading when a notice is dismissed", async () => {
    await failAfterRowLeaves(ORDER_NOT_OPEN);

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(title()).toHaveFocus();
  });

  it("holds Cancel on a company still saving, showing how long, and leaves the others", () => {
    const other: Order = { ...order, id: "o3", stockId: "crst", price: 80 };
    setup({
      orders: [order, other],
      companies: [...companies, { id: "crst", name: "Crest" } as Company],
      saving: { nexo: 2 },
    });

    // Held, not disabled, so a screen reader can reach it and hear why.
    expect(cancelBuy()).toBeEnabled();
    expect(cancelBuy()).toHaveAttribute("aria-disabled", "true");
    expect(cancelBuy()).toHaveAccessibleDescription("Saving 2s");
    expect(within(rows()[0]!).getByText("Saving 2s")).toBeInTheDocument();
    const crest = screen.getByRole("button", { name: "Cancel buy order for Crest at ₹80.00" });
    expect(crest).not.toHaveAttribute("aria-disabled");
  });

  it("takes no click on a held Cancel", async () => {
    const { onCancel } = setup({ saving: { nexo: 0 } });
    await userEvent.click(cancelBuy());
    expect(onCancel).not.toHaveBeenCalled();
    expect(cancelBuy()).toHaveAccessibleDescription("Saving is delayed");
  });
});

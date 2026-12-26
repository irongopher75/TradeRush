import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketDemo } from "./MarketDemo";

const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const figure = (label: string) => screen.getByText(label).nextElementSibling;

describe("MarketDemo", () => {
  beforeEach(() => {
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens on the first company with the starting account, and names the figures", () => {
    render(<MarketDemo />);

    expect(screen.getAllByRole("button", { name: /risk/ })).toHaveLength(6);
    expect(screen.getByRole("button", { name: /^Nexora ₹200/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(
      screen.getByRole("img", {
        name: "Example order book for Nexora. Last price ₹200. Buyers wait below that price and sellers above it.",
      }),
    ).toBeInTheDocument();
    expect(figure("Cash")).toHaveTextContent("₹80,000");
    expect(figure("Nexora shares")).toHaveTextContent("20");
    expect(figure("Net value")).toHaveTextContent("₹1,00,000");
    expect(screen.getByText("The market is open. Nobody has traded yet.")).toBeInTheDocument();
  });

  it("buys, sells and leaves a limit order from the keyboard as well as the mouse", async () => {
    render(<MarketDemo />);

    await press("Buy 5");
    expect(figure("Nexora shares")).toHaveTextContent("25");
    expect(screen.getByText(/^You bought 5\. Nexora went from ₹200/)).toBeInTheDocument();

    screen.getByRole("button", { name: /^Limit buy at/ }).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByText(/^Your order to buy 1 at ₹\d+ is waiting/)).toBeInTheDocument();

    await press("Sell 5");
    expect(figure("Nexora shares")).toHaveTextContent("20");
  });

  it("shows the company that was pressed", async () => {
    render(<MarketDemo />);
    await press(/^Crest/);
    expect(screen.getByRole("button", { name: /^Crest/ })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: /^Nexora/ })).not.toHaveAttribute("aria-current");
    expect(figure("Crest shares")).toHaveTextContent("20");
  });

  it("offers only a way back when the stock halts, and gives it the focus", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MarketDemo />);
    const buy = screen.getByRole("button", { name: "Buy 5" });
    buy.focus();
    for (let i = 0; i < 200 && buy.isConnected; i++) {
      act(() => {
        buy.click();
        vi.advanceTimersByTime(500);
      });
    }

    expect(screen.getByText(/^Halted at ₹220\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Limit buy/ })).not.toBeInTheDocument();
    const reopen = screen.getByRole("button", { name: "Reopen the market" });
    expect(reopen).toHaveFocus();

    act(() => reopen.click());
    expect(screen.getByRole("button", { name: "Buy 5" })).toHaveFocus();
    expect(figure("Cash")).toHaveTextContent("₹80,000");
  });

  it("reads out what your own order did", async () => {
    render(<MarketDemo />);
    await press("Buy 5");
    const line = screen.getByText(/^You bought 5\./);
    expect(line.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
  });

  it("stops when the page goes away", () => {
    vi.useFakeTimers();
    const { unmount } = render(<MarketDemo />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

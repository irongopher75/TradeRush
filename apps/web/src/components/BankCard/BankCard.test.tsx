import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  BORROW_CLOSED,
  CLOSED_MESSAGE,
  lockedMessage,
  type BankResult,
  type PortfolioSnapshot,
  type RiskSnapshot,
} from "@trade-rush/shared";
import { BankCard, type BankCardProps } from "./BankCard";

const risk = (patch: Partial<RiskSnapshot> = {}): RiskSnapshot => ({
  marginOn: true,
  ratio: null,
  loanLimit: 100000,
  borrowable: 100000,
  shortLimit: 50000,
  shortAllowance: 50000,
  buyRoom: {},
  inCall: false,
  ...patch,
});
const portfolio = (debt: number, patch: Partial<RiskSnapshot> = {}): PortfolioSnapshot => ({
  id: "me",
  cash: 80000,
  debt,
  holdings: {},
  averageCost: {},
  availableCash: 80000,
  availableHoldings: {},
  saving: {},
  risk: risk({ borrowable: 100000 - debt, ...patch }),
});
const never = () => new Promise<BankResult>(() => {});

function setup(props: Partial<BankCardProps> = {}) {
  const onBorrow = vi.fn<BankCardProps["onBorrow"]>(props.onBorrow ?? never);
  const onRepay = vi.fn<BankCardProps["onRepay"]>(props.onRepay ?? never);
  const all: BankCardProps = {
    portfolio: portfolio(0),
    connected: true,
    ...props,
    onBorrow,
    onRepay,
  };
  const view = render(<BankCard {...all} />);
  return {
    onBorrow,
    onRepay,
    rerender: (next: Partial<BankCardProps>) => view.rerender(<BankCard {...all} {...next} />),
  };
}

const figure = (name: string) => screen.getByText(name, { selector: "dt" }).nextElementSibling!;
const amount = () => screen.getByLabelText("Amount");
const borrowButton = () => screen.getByRole("button", { name: "Borrow" });
const repayButton = () => screen.getByRole("button", { name: "Repay" });
const status = () => screen.getByRole("status");

describe("BankCard", () => {
  it("holds each figure's place while loading, and says Loading once", () => {
    setup({ portfolio: null });
    expect(screen.getByRole("region", { name: "Bank" })).toBeInTheDocument();
    expect(screen.getAllByText("Loading")).toHaveLength(5);
    expect(document.querySelectorAll("[data-sr-only]")).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the loan, limit, what can be borrowed and the ratio against the call line", () => {
    setup({ portfolio: portfolio(20000, { ratio: 2.4567 }) });
    expect(figure("Loan")).toHaveTextContent("₹20,000.00");
    expect(figure("Loan limit")).toHaveTextContent("₹1,00,000.00");
    expect(figure("You can borrow")).toHaveTextContent("₹80,000.00");
    expect(figure("Margin ratio")).toHaveTextContent("2.46×");
    expect(figure("Margin ratio")).toHaveTextContent("Call below 1.50×");
    expect(figure("Margin ratio").querySelector("[data-tone]")).toBeNull();
  });

  it("says when nothing is borrowed or short, and why Repay is shut", () => {
    setup();
    expect(figure("Margin ratio")).toHaveTextContent("No loan or short");
    expect(repayButton()).toHaveAttribute("aria-disabled", "true");
    expect(repayButton()).toHaveAccessibleDescription("You have no loan to repay.");
    expect(borrowButton()).toHaveAttribute("aria-disabled", "true");
    expect(borrowButton()).toHaveAccessibleDescription("Enter an amount.");
  });

  it("uses the warning colour close to the call line and a badge in a call, never the loss colour", () => {
    const { rerender } = setup({ portfolio: portfolio(20000, { ratio: 2 }) });
    expect(figure("Margin ratio").querySelector('[data-tone="warn"]')).toHaveTextContent("2.00×");
    expect(screen.getByText("Close to a margin call")).toBeInTheDocument();

    rerender({ portfolio: portfolio(20000, { ratio: 1.4, inCall: true }) });
    expect(screen.getByText("Margin call")).toBeInTheDocument();
    expect(screen.queryByText("Close to a margin call")).not.toBeInTheDocument();
    expect(document.querySelector("[data-trend]")).toBeNull();
  });

  it("is calm while borrowing is closed, with nothing to do when nothing is owed", () => {
    setup({ portfolio: portfolio(0, { marginOn: false, borrowable: 0 }) });
    expect(screen.getByText(BORROW_CLOSED)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Amount")).not.toBeInTheDocument();
  });

  it("still shows the loan and lets it be repaid while borrowing is closed", async () => {
    const { onRepay } = setup({
      portfolio: portfolio(5000, { marginOn: false, ratio: 17 }),
      onRepay: () => Promise.resolve({ ok: true, amount: 2500 }),
    });
    expect(screen.getByText(BORROW_CLOSED)).toBeInTheDocument();
    expect(figure("Loan")).toHaveTextContent("₹5,000.00");
    expect(screen.queryByRole("button", { name: "Borrow" })).not.toBeInTheDocument();

    await userEvent.type(amount(), "2500");
    await userEvent.click(repayButton());
    expect(onRepay).toHaveBeenCalledWith(2500);
    expect(status()).toHaveTextContent("Repaid ₹2,500.00.");
  });

  it("shows the borrow pending, then confirms it in the status line", async () => {
    let answer!: (result: BankResult) => void;
    const { onBorrow } = setup({ onBorrow: () => new Promise((resolve) => (answer = resolve)) });

    await userEvent.type(amount(), "10000");
    await userEvent.click(borrowButton());
    expect(borrowButton()).toHaveAttribute("aria-busy", "true");
    expect(repayButton()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(borrowButton());
    expect(onBorrow).toHaveBeenCalledTimes(1);
    expect(onBorrow).toHaveBeenCalledWith(10000);

    await act(async () => answer({ ok: true, amount: 10000 }));
    expect(borrowButton()).not.toHaveAttribute("aria-busy");
    expect(status()).toHaveTextContent("Borrowed ₹10,000.00.");
    expect(amount()).toHaveValue("");
  });

  it("shows the server's refusal in the same place, and keeps the amount", async () => {
    setup({
      onBorrow: () =>
        Promise.resolve({ ok: false, error: "You can borrow up to ₹10,000.00 more." }),
    });
    await userEvent.type(amount(), "20000");
    await userEvent.click(borrowButton());
    expect(status()).toHaveTextContent("You can borrow up to ₹10,000.00 more.");
    expect(amount()).toHaveValue("20000");
  });

  it("clears an old answer once a new amount is typed", async () => {
    setup({ onBorrow: () => Promise.resolve({ ok: true, amount: 5 }) });
    await userEvent.type(amount(), "5");
    await userEvent.click(borrowButton());
    expect(status()).toHaveTextContent("Borrowed ₹5.00.");
    await userEvent.type(amount(), "1");
    expect(status()).toHaveTextContent("");
  });

  it("refuses an amount the server would not take", async () => {
    setup();
    await userEvent.type(amount(), "10.001");
    expect(
      screen.getByText("Enter an amount above ₹0, with at most two decimals."),
    ).toBeInTheDocument();
    expect(borrowButton()).toHaveAttribute("aria-disabled", "true");
  });

  it("shuts both actions with the reason while offline, and marks the figures not live", () => {
    setup({ portfolio: portfolio(5000, { ratio: 3 }), connected: false });
    expect(screen.getByText("Not live")).toBeInTheDocument();
    expect(borrowButton()).toHaveAttribute("aria-disabled", "true");
    expect(repayButton()).toHaveAccessibleDescription(
      "You are offline. Borrowing and repaying are paused until you reconnect.",
    );
  });

  it("says when the limit is reached", async () => {
    setup({ portfolio: portfolio(100000, { ratio: 1.9 }) });
    await userEvent.type(amount(), "1");
    expect(borrowButton()).toHaveAttribute("aria-disabled", "true");
    expect(borrowButton()).toHaveAccessibleDescription("You have borrowed up to your limit.");
    expect(repayButton()).not.toHaveAttribute("aria-disabled");
  });
});

describe("BankCard for a group", () => {
  const member = { onBreak: false, captain: "Lions", isCaptain: false, members: [], invites: [] };

  it("holds Borrow and Repay for a member, with the captain named, even on a break", () => {
    setup({ portfolio: portfolio(5000), group: { ...member, onBreak: true } });

    for (const control of [borrowButton(), repayButton()]) {
      expect(control).toHaveAttribute("aria-disabled", "true");
      expect(control).toHaveAccessibleDescription("Only Lions can trade for this group.");
    }
  });

  it("leaves them to the captain", async () => {
    setup({ portfolio: portfolio(5000), group: { ...member, captain: "Bulls", isCaptain: true, onBreak: true } });
    await userEvent.type(amount(), "10");

    expect(borrowButton()).not.toHaveAttribute("aria-disabled");
    expect(repayButton()).not.toHaveAttribute("aria-disabled");
  });


  it("says why loans are locked, in the server's words, in place of the closed note", () => {
    const locked = lockedMessage("loans", 3);
    setup({ portfolio: portfolio(0, { marginOn: false, borrowable: 0 }), lockedReason: locked });
    expect(screen.getByText(locked)).toBeVisible();
    expect(screen.queryByText(BORROW_CLOSED)).not.toBeInTheDocument();
  });

  it("gives the lock as the reason on Borrow, should margin be on while loans are locked", () => {
    const locked = lockedMessage("loans", 3);
    setup({ lockedReason: locked });
    expect(borrowButton()).toHaveAttribute("aria-disabled", "true");
    expect(borrowButton()).toHaveAccessibleDescription(locked);
  });

  it("shows a refused borrow's locked message exactly as sent", async () => {
    const locked = lockedMessage("loans", 3);
    setup({ onBorrow: () => Promise.resolve({ ok: false, error: locked }) });
    await userEvent.type(amount(), "100");
    await userEvent.click(borrowButton());
    expect(status()).toHaveTextContent(locked);
  });
});

describe("BankCard after the closing bell", () => {
  it("holds both buttons and says once that the market has closed", async () => {
    const { onBorrow, onRepay } = setup({ portfolio: portfolio(500), closed: true });
    await userEvent.type(amount(), "100");
    await userEvent.click(borrowButton());
    await userEvent.click(repayButton());

    expect(borrowButton()).toHaveAttribute("aria-disabled", "true");
    expect(repayButton()).toHaveAttribute("aria-disabled", "true");
    expect(borrowButton()).toHaveAccessibleDescription(CLOSED_MESSAGE);
    expect(repayButton()).toHaveAccessibleDescription(CLOSED_MESSAGE);
    expect(screen.getAllByText(CLOSED_MESSAGE)).toHaveLength(1);
    expect(onBorrow).not.toHaveBeenCalled();
    expect(onRepay).not.toHaveBeenCalled();
  });

  it("says the market has closed, once, when margin is off, with or without a loan", () => {
    const { rerender } = setup({ portfolio: portfolio(500, { marginOn: false }), closed: true });
    expect(screen.getAllByText(CLOSED_MESSAGE)).toHaveLength(1);
    expect(screen.queryByText(BORROW_CLOSED)).not.toBeInTheDocument();

    rerender({ portfolio: portfolio(0, { marginOn: false }) });
    expect(screen.getAllByText(CLOSED_MESSAGE)).toHaveLength(1);
    expect(screen.queryByText(BORROW_CLOSED)).not.toBeInTheDocument();
  });
});

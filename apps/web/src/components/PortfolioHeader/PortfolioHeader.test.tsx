import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PortfolioHeader, type PortfolioHeaderProps } from "./PortfolioHeader";

const props: PortfolioHeaderProps = {
  teamName: "Bulls",
  value: 101000,
  cashFree: 79500.5,
  connected: true,
  onLogout: () => {},
};
const header = (changes: Partial<PortfolioHeaderProps> = {}) =>
  render(<PortfolioHeader {...props} {...changes} />);

describe("PortfolioHeader", () => {
  it("shows the team, its value, the change since the start and free cash", () => {
    header();

    expect(screen.getByRole("heading", { level: 1, name: "Bulls" })).toBeInTheDocument();
    expect(screen.getByText("₹1,01,000.00")).toBeInTheDocument();
    expect(screen.getByText("+₹1,000.00 (+1.00%)")).toHaveAttribute("data-trend", "up");
    expect(screen.getByText(/from ₹1,00,000\.00/)).toBeInTheDocument();
    expect(screen.getByText("₹79,500.50")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();
    expect(screen.queryByText("Loading")).not.toBeInTheDocument();
  });

  it.each([
    [99000, "-₹1,000.00 (-1.00%)", "down"],
    [100000, "₹0.00 (0.00%)", "flat"],
  ])("marks a value of %d as %s", (value, change, trend) => {
    header({ value });
    expect(screen.getByText(change)).toHaveAttribute("data-trend", trend);
  });

  it("in a group, shows your own share and the change in it, beside the group's total", () => {
    header({ value: 100140, cashFree: 400000, group: { share: 0.2, value: 500700 } });

    expect(screen.getByText("Your share of the group")).toBeInTheDocument();
    expect(screen.queryByText("Portfolio value")).not.toBeInTheDocument();
    expect(screen.getByText("₹1,00,140.00")).toBeInTheDocument();
    expect(screen.getByText("+₹140.00 (+0.14%)")).toBeInTheDocument();
    expect(screen.getByText("20.00% of the group's ₹5,00,700.00")).toBeInTheDocument();
    // The cash is spent for the whole group, so it is the group's.
    expect(screen.getByText("Group's cash free")).toBeInTheDocument();
    expect(screen.getByText("₹4,00,000.00")).toBeInTheDocument();
  });

  it("holds its place while the figures load", () => {
    header({ value: null, cashFree: null, connected: false });

    expect(screen.getByText("Portfolio value")).toBeInTheDocument();
    expect(screen.getByText("Cash free")).toBeInTheDocument();
    // Three places held, and one word read out for all of them.
    expect(document.querySelectorAll('[data-placeholder][aria-hidden="true"]')).toHaveLength(3);
    expect(document.querySelectorAll("[data-sr-only]")).toHaveLength(1);
    expect(screen.queryByText(/₹0/)).not.toBeInTheDocument();
    expect(screen.queryByText("Not live")).not.toBeInTheDocument();
  });

  it("says it is reconnecting and that the figures are not live", () => {
    header({ connected: false });

    expect(screen.getByText("Reconnecting")).toBeInTheDocument();
    expect(screen.getByText("Not live")).toBeInTheDocument();
    expect(screen.getByText("₹1,01,000.00").closest("[data-live]")).toHaveAttribute(
      "data-live",
      "false",
    );
  });

  it("logs out on request", async () => {
    const onLogout = vi.fn();
    header({ onLogout });
    await userEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});

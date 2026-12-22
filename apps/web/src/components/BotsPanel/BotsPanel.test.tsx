import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BotRow } from "@trade-rush/shared";
import { BotsPanel } from "./BotsPanel";

const bot = (kind: BotRow["kind"], extra: Partial<BotRow> = {}): BotRow => ({
  kind,
  name: kind === "momentum" ? "Market bot (Momentum)" : "Market bot (Contrarian)",
  cash: 21000,
  netValue: 40000,
  holdings: { a: 5, b: 7 },
  openOrders: 2,
  ordersPlaced: 31,
  failedTicks: 0,
  lastActionAt: Date.UTC(2026, 11, 18, 9, 30, 0),
  lastAction: "buy 5 NEXO at 120",
  ...extra,
});

describe("BotsPanel", () => {
  it("shows both bots with their figures and last order", () => {
    render(<BotsPanel bots={[bot("momentum"), bot("contrarian", { failedTicks: 3, lastAction: null, lastActionAt: null })]} botsOn live />);

    expect(screen.getByRole("region", { name: "Market bots" })).toBeInTheDocument();
    const momentum = screen.getByRole("row", { name: /Momentum/ });
    expect(within(momentum).getByText("On")).toBeInTheDocument();
    expect(within(momentum).getByText("12")).toBeInTheDocument();
    expect(within(momentum).getByText("buy 5 NEXO at 120")).toBeInTheDocument();
    const contrarian = screen.getByRole("row", { name: /Contrarian/ });
    expect(within(contrarian).getByText("3")).toBeInTheDocument();
    expect(within(contrarian).getByText("None yet")).toBeInTheDocument();
  });

  it("marks the bots Off when the organizer's switch is off", () => {
    render(<BotsPanel bots={[bot("momentum")]} botsOn={false} live />);
    expect(screen.getByText("Off")).toBeInTheDocument();
  });

  it("says when the bots do not exist yet, and holds a loading state before the first snapshot", () => {
    const { rerender } = render(<BotsPanel bots={null} botsOn live />);
    expect(screen.getByRole("table", { name: "Market bots" })).toHaveAttribute("aria-busy", "true");

    rerender(<BotsPanel bots={[]} botsOn live />);
    expect(screen.getByText(/once the market is opened/)).toBeInTheDocument();
  });

  it("warns that the figures are the last received when offline", () => {
    render(<BotsPanel bots={[bot("momentum")]} botsOn live={false} />);
    expect(screen.getByText(/Offline\. These are the last figures received/)).toBeInTheDocument();
  });
});

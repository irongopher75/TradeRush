import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Holdings, type HoldingRow } from "./Holdings";

const rows: HoldingRow[] = [
  { stockId: "nexo", name: "Nexora", quantity: 1500, averageCost: 200, value: 315000, gain: 15000 },
  { stockId: "apex", name: "Apex", quantity: 20, averageCost: 180, value: 3420, gain: -180 },
  { stockId: "crst", name: "Crest", quantity: 20, averageCost: 90, value: 1800, gain: 0 },
];
const row = (name: string) => screen.getByRole("row", { name: new RegExp(name) });

describe("Holdings", () => {
  it("shows each holding's shares, average price paid, value and signed gain", () => {
    render(<Holdings rows={rows} />);

    expect(screen.getByRole("region", { name: "My shares" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Company",
      "Shares",
      "Average paid",
      "Value now",
      "Gain or loss",
    ]);
    expect(within(row("Nexora")).getByRole("rowheader")).toHaveTextContent("Nexora");
    expect(
      within(row("Nexora"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["1,500", "₹200.00", "₹3,15,000.00", "+₹15,000.00"]);
    expect(screen.getByText("+₹15,000.00")).toHaveAttribute("data-trend", "up");
    expect(screen.getByText("-₹180.00")).toHaveAttribute("data-trend", "down");
    expect(screen.getByText("₹0.00")).toHaveAttribute("data-trend", "flat");
  });

  it("shows a short as a negative holding with a Short badge, gaining as the price falls", () => {
    const short = { stockId: "nexo", name: "Nexora", quantity: -10, averageCost: 200, value: -1800, gain: 200 };
    render(<Holdings rows={[short, rows[1]!]} />);

    const cells = within(row("Nexora")).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("Short-10");
    expect(within(cells[0]!).getByText("Short")).toBeInTheDocument();
    expect(cells[2]).toHaveTextContent("-₹1,800.00");
    expect(screen.getByText("+₹200.00")).toHaveAttribute("data-trend", "up");
    expect(within(row("Apex")).queryByText("Short")).not.toBeInTheDocument();
  });

  it("flashes a value that moves", () => {
    const { rerender } = render(<Holdings rows={rows} />);
    expect(screen.getByText("₹3,420.00")).not.toHaveAttribute("data-flash");

    rerender(<Holdings rows={[{ ...rows[1]!, value: 3500 }]} />);

    expect(screen.getByText("₹3,500.00")).toHaveAttribute("data-flash", "up");
  });

  it("does not flash when a trade changes the shares rather than the price", () => {
    const { rerender } = render(<Holdings rows={[rows[1]!]} />);

    rerender(<Holdings rows={[{ ...rows[1]!, quantity: 10, value: 1710 }]} />);
    expect(screen.getByText("₹1,710.00")).not.toHaveAttribute("data-flash");

    rerender(<Holdings rows={[{ ...rows[1]!, quantity: 30, value: 5130 }]} />);
    expect(screen.getByText("₹5,130.00")).not.toHaveAttribute("data-flash");
  });

  it("holds its place while loading, without claiming there is nothing", () => {
    render(<Holdings rows={null} />);

    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("You hold no shares.")).not.toBeInTheDocument();
  });

  it("says why there is nothing to show when the companies fail to load", () => {
    render(<Holdings rows={null} failed />);

    expect(
      screen.getByText(
        "Your shares cannot be shown because the companies did not load. Use Try again under Companies.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says when you hold nothing", () => {
    render(<Holdings rows={[]} />);

    expect(screen.getByText("You hold no shares.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says how the shares are valued, and nothing of it when there are none", () => {
    const note = "Valued at the average price of the last few minutes, so one trade cannot move it.";
    const { rerender } = render(<Holdings rows={rows} />);
    expect(screen.getByText(note)).toBeInTheDocument();
    rerender(<Holdings rows={[]} />);
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });

  it("marks only the stocks still saving, and says when saving is delayed", () => {
    render(<Holdings rows={rows} saving={{ apex: 3, crst: 0 }} />);

    expect(row("Apex")).toHaveTextContent("Saving 3s");
    expect(row("Crest")).toHaveTextContent("Saving is delayed");
    expect(row("Nexora")).not.toHaveTextContent("Saving");
  });
});

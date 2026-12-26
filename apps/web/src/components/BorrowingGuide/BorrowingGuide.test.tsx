import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BorrowingGuide } from "./BorrowingGuide";

const heading = () => screen.getByRole("heading", { level: 2 });
const slider = () => screen.getByRole("slider", { name: "Borrowed (drag to change)" });
const borrow = (amount: number) =>
  fireEvent.change(slider(), { target: { value: String(amount) } });

describe("BorrowingGuide", () => {
  it("opens on a loan of ₹60,000 and the fall that brings a margin call", () => {
    render(<BorrowingGuide />);
    expect(heading()).toHaveTextContent("Borrow ₹60,000 and a 44% fall brings a margin call.");
    expect(screen.getByText("Margin call below ₹90,000")).toBeInTheDocument();
    expect(slider()).toHaveAttribute("aria-valuetext", heading().textContent);
  });

  it("follows the slider up to the loan limit", () => {
    render(<BorrowingGuide />);
    expect(slider()).toHaveAttribute("max", "100000");
    borrow(100_000);
    expect(heading()).toHaveTextContent("Borrow ₹1,00,000 and a 25% fall brings a margin call.");
    expect(screen.getByText("Margin call below ₹1,50,000")).toBeInTheDocument();
  });

  it("has no margin call for someone who borrows nothing", () => {
    render(<BorrowingGuide />);
    borrow(0);
    expect(heading()).toHaveTextContent("Borrow nothing and no fall brings a margin call.");
    expect(screen.queryByText(/^Margin call below/)).not.toBeInTheDocument();
  });

  it("draws a block for every ₹5,000: yours, borrowed and not taken", () => {
    const { container } = render(<BorrowingGuide />);
    const count = (kind: string) => container.querySelectorAll(`[data-kind="${kind}"]`).length;
    expect([count("own"), count("borrowed"), count("free")]).toEqual([20, 12, 8]);
  });

  it("says that a margin call takes cash before shares", () => {
    render(<BorrowingGuide />);
    expect(
      screen.getByText(/repays from your cash first, then sells your shares/),
    ).toBeInTheDocument();
  });
});

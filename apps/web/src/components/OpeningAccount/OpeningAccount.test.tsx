import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OpeningAccount } from "./OpeningAccount";

const rows = () =>
  screen.getAllByRole("row").map((row) => [...row.children].map((cell) => cell.textContent));

describe("OpeningAccount", () => {
  it("adds up the starting cash and shares for the team being named", () => {
    render(<OpeningAccount owner="Bulls" />);
    expect(screen.getByRole("table", { name: "Bulls opens with ₹1,00,000" })).toBeInTheDocument();
    expect(rows()).toEqual([
      ["Company", "Shares", "Price", "Value"],
      ["Nexora", "20", "₹200", "₹4,000"],
      ["Apex", "20", "₹180", "₹3,600"],
      ["Solstice", "20", "₹150", "₹3,000"],
      ["Medivanta", "20", "₹220", "₹4,400"],
      ["Volt", "20", "₹160", "₹3,200"],
      ["Crest", "20", "₹90", "₹1,800"],
      ["Cash", "₹80,000"],
      ["Total", "₹1,00,000"],
    ]);
  });
});

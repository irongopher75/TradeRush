import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GameRules } from "./GameRules";

const rule = (term: string) => screen.getByText(term).nextElementSibling;

describe("GameRules", () => {
  it("states the limits the server keeps", () => {
    render(<GameRules />);
    expect(rule("Sudden moves")).toHaveTextContent(
      "An order more than 10% from the recent price is refused. A 10% move within 2 minutes stops trading in that stock for 60 seconds.",
    );
    expect(rule("Holding limit")).toHaveTextContent(
      "25% of a company or 40 shares, whichever is more. A merged group counts as one team.",
    );
    expect(rule("Order speed")).toHaveTextContent("No more than 5 orders in 2 seconds.");
  });

  it("says what is counted at the closing bell", () => {
    render(<GameRules />);
    expect(
      screen.getByRole("heading", { name: "Highest net value at the closing bell wins." }),
    ).toBeInTheDocument();
    expect(screen.getByText(/at their average price, not the last one/)).toBeInTheDocument();
    expect(screen.getByText(/In a group, your own share of it counts\./)).toBeInTheDocument();
  });
});

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BreakBanner } from "./BreakBanner";

describe("BreakBanner", () => {
  it("says the market is on a break and that merges and splits are open", () => {
    render(<BreakBanner onBreak />);

    expect(screen.getByRole("status")).toHaveTextContent("The market is on a break.");
    expect(screen.getByRole("status")).toHaveTextContent("merge");
    expect(screen.getByRole("status")).toHaveTextContent("split");
  });

  it("shows nothing off a break", () => {
    const { container } = render(<BreakBanner onBreak={false} />);

    expect(container).toBeEmptyDOMElement();
  });
});

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CLOSED_MESSAGE, PAUSED_MESSAGE } from "@trade-rush/shared";
import { BreakBanner } from "./BreakBanner";

describe("BreakBanner", () => {
  it("while merging is open, says a break is the time to merge and split", () => {
    render(<BreakBanner onBreak phase="running" mergersOpen />);

    expect(screen.getByRole("status")).toHaveTextContent("The market is on a break.");
    expect(screen.getByRole("status")).toHaveTextContent("merge");
    expect(screen.getByRole("status")).toHaveTextContent("split");
  });

  it("while merging is locked, says only that the market is on a break", () => {
    render(<BreakBanner onBreak phase="running" mergersOpen={false} />);

    expect(screen.getByRole("status")).toHaveTextContent(/^The market is on a break\. No orders can be placed\.$/);
  });

  it("shows nothing while the market trades", () => {
    const { container } = render(<BreakBanner onBreak={false} phase="running" mergersOpen />);

    expect(container).toBeEmptyDOMElement();
  });

  it("says trading is paused while the round is, on a break or not", () => {
    const { rerender } = render(<BreakBanner onBreak={false} phase="paused" mergersOpen={false} />);
    expect(screen.getByRole("status")).toHaveTextContent(`${PAUSED_MESSAGE} No orders can be placed.`);

    rerender(<BreakBanner onBreak phase="paused" mergersOpen={false} />);
    expect(screen.getByRole("status")).toHaveTextContent(`${PAUSED_MESSAGE} No orders can be placed.`);
  });

  it("after the closing bell, says the market has closed and does not invite merging", () => {
    render(<BreakBanner onBreak phase="ended" mergersOpen />);

    expect(screen.getByRole("status")).toHaveTextContent(CLOSED_MESSAGE);
    expect(screen.getByRole("status")).not.toHaveTextContent("merge");
    expect(screen.getByRole("status")).not.toHaveTextContent("break");
  });
});

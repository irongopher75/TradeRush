import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Company, MarginCallNotice as Notice } from "@trade-rush/shared";
import { MarginCallNotice } from "./MarginCallNotice";

const companies = [
  { id: "nexo", name: "Nexora" },
  { id: "crst", name: "Crest" },
] as Company[];
const notice: Notice = {
  id: "n1",
  at: 0,
  repaid: 2160,
  sold: [{ stockId: "nexo", quantity: 12, amount: 2160 }],
  covered: [],
  ratioBefore: 1.41,
  ratioAfter: 1.7612,
  finished: true,
};

function setup(next: Partial<Notice> = {}) {
  const onDismiss = vi.fn();
  render(
    <MarginCallNotice
      notice={{ ...notice, ...next }}
      companies={companies}
      onDismiss={onDismiss}
    />,
  );
  return { onDismiss };
}

describe("MarginCallNotice", () => {
  it("says what was sold and repaid, and how the ratio moved", () => {
    setup();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Margin call: sold 12 Nexora for ₹2,160.00, repaid ₹2,160.00. Ratio 1.41× → 1.76×.",
    );
  });

  it("lists every sale and every short bought back", () => {
    setup({
      sold: [
        { stockId: "nexo", quantity: 12, amount: 2160 },
        { stockId: "crst", quantity: 1, amount: 90.5 },
      ],
      covered: [{ stockId: "crst", quantity: 3, amount: 270 }],
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Margin call: sold 12 Nexora for ₹2,160.00, sold 1 Crest for ₹90.50, bought back 3 Crest for ₹270.00, repaid ₹2,160.00.",
    );
  });

  it("leaves out a repayment of nothing, and says when nothing is owed after", () => {
    setup({
      repaid: 0,
      sold: [],
      covered: [{ stockId: "nexo", quantity: 5, amount: 900 }],
      ratioAfter: null,
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Margin call: bought back 5 Nexora for ₹900.00. Ratio 1.41× → no loan or short left.",
    );
  });

  it("says more may be sold while the call is not finished", () => {
    setup({ finished: false });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "More will be sold at the next check if needed.",
    );
  });

  it.each([
    [false, "Margin call: nothing could be sold or repaid yet. Ratio 1.41× → 1.76×."],
    [true, "Margin call over: nothing was sold or repaid. Ratio 1.41× → 1.76×."],
  ])("writes a whole sentence when nothing was done (finished: %s)", (finished, text) => {
    setup({ repaid: 0, sold: [], covered: [], finished });
    expect(screen.getByRole("alert")).toHaveTextContent(text);
  });

  it("is dismissed by its id, without taking the focus on arrival", async () => {
    const { onDismiss } = setup();
    expect(document.activeElement).toBe(document.body);
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledWith("n1");
  });
});

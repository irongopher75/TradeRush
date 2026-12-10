import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Company, FeedItem } from "@trade-rush/shared";
import { NewsStrip, type NewsStripProps } from "./NewsStrip";

const companies: Company[] = [
  {
    id: "nexo",
    symbol: "NEXO",
    name: "Nexora",
    sector: "Technology",
    risk: "high",
    profile: "",
    openingPrice: 200,
  },
];
const long =
  "Nexora wins a state contract worth three years of revenue, and its rivals say they will appeal the award";
const latest: FeedItem = { id: "f1", type: "news", stockId: "nexo", headline: long, postedAt: 0 };

function setup(props: Partial<NewsStripProps> = {}) {
  const onOpen = vi.fn();
  const view = render(
    <NewsStrip latest={latest} unread={0} companies={companies} onOpen={onOpen} {...props} />,
  );
  return { ...view, onOpen };
}

describe("NewsStrip", () => {
  it("is a button with the latest headline in full for screen readers", () => {
    setup();

    const strip = screen.getByRole("button");
    expect(strip).toHaveAccessibleName(new RegExp(`News.*NEXO.*${long}`));
  });

  it("labels a rumour as unconfirmed", () => {
    setup({ latest: { ...latest, type: "rumour", stockId: undefined } });

    expect(screen.getByRole("button")).toHaveTextContent("Rumour — unconfirmed");
    expect(screen.getByRole("button")).not.toHaveTextContent("NEXO");
  });

  it("shows the unread count only when there is one", () => {
    const { rerender, onOpen } = setup();
    expect(screen.getByRole("button")).not.toHaveTextContent(/new/);

    rerender(<NewsStrip latest={latest} unread={4} companies={companies} onOpen={onOpen} />);
    expect(screen.getByRole("button")).toHaveTextContent("4 new");
  });

  it("calls onOpen when clicked", async () => {
    const { onOpen } = setup();

    await userEvent.click(screen.getByRole("button"));

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("shows text from the server as text", () => {
    setup({ latest: { ...latest, headline: "<b>x</b>" } });

    expect(screen.getByRole("button")).toHaveTextContent("<b>x</b>");
    expect(screen.getByRole("button").querySelector("b")).toBeNull();
  });

  it("keeps its place, saying what will appear there, until there is an item", () => {
    const { container, rerender, onOpen } = setup({ latest: null });
    const holder = container.firstElementChild;

    expect(holder).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(holder).toHaveTextContent("The latest news appears here.");

    rerender(<NewsStrip latest={latest} unread={1} companies={companies} onOpen={onOpen} />);
    expect(container.firstElementChild).toBe(holder);
    expect(screen.getByRole("button")).toBeInTheDocument();
    expect(holder).not.toHaveTextContent("The latest news appears here.");
  });
});

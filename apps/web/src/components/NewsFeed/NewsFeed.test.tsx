import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Company, FeedItem } from "@trade-rush/shared";
import { FLASH_MS } from "../../lib/motion";
import { formatTime } from "../../lib/format";
import { stubIntersection } from "../../test/intersection";
import { NewsFeed, type NewsFeedProps } from "./NewsFeed";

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
const at = new Date(2026, 11, 10, 14, 5).getTime();
const news: FeedItem = {
  id: "f1",
  type: "news",
  stockId: "nexo",
  headline: "Nexora wins a state contract",
  body: "Worth three years of revenue.",
  postedAt: at,
};
const rumour: FeedItem = {
  id: "f2",
  type: "rumour",
  headline: "A merger is being talked about",
  postedAt: at + 60_000,
};
const dividend: FeedItem = {
  id: "f3",
  type: "dividend",
  stockId: "nexo",
  headline: "Nexora pays a dividend",
  perShare: 2.5,
  postedAt: at + 120_000,
};

let show: ReturnType<typeof stubIntersection>;
const reduced = (matches: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({ matches, media: query }));

function setup(props: Partial<NewsFeedProps> = {}) {
  const all: NewsFeedProps = {
    items: [news],
    companies,
    receipts: {},
    unread: 0,
    connected: true,
    onSeen: vi.fn(),
    ...props,
  };
  const view = render(<NewsFeed {...all} />);
  return {
    ...view,
    props: all,
    update: (next: Partial<NewsFeedProps>) => view.rerender(<NewsFeed {...all} {...next} />),
  };
}
const card = () => screen.getByRole("region", { name: "News" });
const items = () => within(card()).queryAllByRole("listitem");
const announcer = () => document.querySelector("[aria-live='polite']")!;

beforeEach(() => {
  show = stubIntersection();
  reduced(false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("NewsFeed", () => {
  it("holds its place while loading and says Loading once", () => {
    setup({ items: null });

    expect(within(card()).getByRole("list")).toHaveAttribute("aria-busy", "true");
    expect(
      within(card())
        .getAllByText("Loading")
        .filter((el) => !el.hasAttribute("aria-hidden")),
    ).toHaveLength(1);
    expect(card().querySelectorAll("[data-placeholder]").length).toBeGreaterThan(0);
  });

  it("can be scrolled from the keyboard once it has items", () => {
    const { update } = setup({ items: null });
    expect(within(card()).getByRole("list")).not.toHaveAttribute("tabindex");

    update({ items: [news] });
    expect(within(card()).getByRole("list")).toHaveAttribute("tabindex", "0");
  });

  it("says when there is no news yet", () => {
    setup({ items: [] });

    expect(card()).toHaveTextContent(
      "No news yet. Announcements appear here the moment they are posted.",
    );
    expect(items()).toHaveLength(0);
  });

  it("lists items newest first with their label, company, words and time", () => {
    setup({ items: [news, rumour] });

    const [first, second] = items();
    expect(first).toHaveTextContent("Rumour — unconfirmed");
    expect(first).toHaveTextContent("A merger is being talked about");
    expect(first).toHaveTextContent(formatTime(rumour.postedAt));
    expect(first).not.toHaveTextContent("NEXO");
    expect(second).toHaveTextContent("News");
    expect(second).toHaveTextContent("NEXO");
    expect(second).toHaveTextContent("Nexora wins a state contract");
    expect(second).toHaveTextContent("Worth three years of revenue.");
    expect(second).toHaveTextContent(formatTime(news.postedAt));
  });

  it("shows what a dividend paid, and what you received only if you did", () => {
    const { update } = setup({ items: [dividend] });

    expect(items()[0]).toHaveTextContent("Dividend");
    expect(items()[0]).toHaveTextContent("Paid ₹2.50 per share");
    expect(items()[0]).not.toHaveTextContent("You received");

    update({ items: [dividend], receipts: { f3: 40 } });

    expect(items()[0]).toHaveTextContent("You received ₹40.00");
  });

  it("says what a short paid for a dividend, without the loss colour", () => {
    setup({ items: [dividend], receipts: { f3: -25 } });
    expect(items()[0]).toHaveTextContent("You paid ₹25.00");
    expect(items()[0]).not.toHaveTextContent("You received");
    expect(items()[0]!.querySelector("[data-trend]")).toBeNull();
  });

  it("labels halts, resumes and the bot notice as Market", () => {
    setup({ items: [{ id: "m1", type: "market", headline: "Trading in Nexora is halted.", postedAt: at }] });
    expect(items()[0]).toHaveTextContent("Market");
  });

  it("shows text from the server as text, never as markup", () => {
    setup({ items: [{ ...news, headline: "<b>x</b>", body: "<img src=x onerror=alert(1)>" }] });

    expect(items()[0]).toHaveTextContent("<b>x</b>");
    expect(items()[0]).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(card().querySelector("b, img")).toBeNull();
  });

  it("marks itself not live while disconnected, once it has something to show", () => {
    const { update } = setup({ items: null, connected: false });
    expect(within(card()).queryByText("Not live")).not.toBeInTheDocument();

    update({ items: [news], connected: false });
    expect(within(card()).getByText("Not live")).toBeInTheDocument();

    update({ items: [news], connected: true });
    expect(within(card()).queryByText("Not live")).not.toBeInTheDocument();
  });

  it("shows the unread count", () => {
    setup({ unread: 3 });

    expect(within(card()).getByText("3 new")).toBeInTheDocument();
  });

  it("flashes a new item briefly, but not the ones it loaded with", () => {
    vi.useFakeTimers();
    const { update } = setup({ items: [news] });
    expect(items()[0]).not.toHaveAttribute("data-flash");

    update({ items: [news, rumour] });
    expect(items()[0]).toHaveAttribute("data-flash", "new");
    expect(items()[1]).not.toHaveAttribute("data-flash");

    act(() => vi.advanceTimersByTime(FLASH_MS));
    expect(items()[0]).not.toHaveAttribute("data-flash");
  });

  it("does not flash with reduced motion", () => {
    reduced(true);
    const { update } = setup({ items: [news] });

    update({ items: [news, rumour] });

    expect(items()[0]).not.toHaveAttribute("data-flash");
  });

  it("announces each new item once, and nothing it loaded with", () => {
    const { update } = setup({ items: null });
    update({ items: [news] });
    expect(announcer()).toBeEmptyDOMElement();

    // The store keeps the same list while only the unread count changes.
    const two = [news, rumour];
    update({ items: two });
    expect(announcer()).toHaveTextContent("Rumour — unconfirmed: A merger is being talked about");
    const said = announcer().textContent;

    update({ items: two, unread: 1 });
    expect(announcer().textContent).toBe(said);

    update({ items: [news, rumour, dividend] });
    expect(announcer()).toHaveTextContent("Dividend, NEXO: Nexora pays a dividend");
    expect(announcer()).not.toHaveTextContent("merger");
  });

  it("announces without taking the focus", () => {
    const { update } = setup({ items: [news] });
    const before = document.activeElement;

    update({ items: [news, rumour] });

    expect(document.activeElement).toBe(before);
  });

  it("is seen when at least half of it is in view", () => {
    const onSeen = vi.fn();
    const { update } = setup({ unread: 2, onSeen });

    show(0.3);
    expect(onSeen).not.toHaveBeenCalled();

    show(0.5);
    expect(onSeen).toHaveBeenCalledTimes(1);

    // Still in view as another item arrives.
    update({ unread: 1, onSeen });
    expect(onSeen).toHaveBeenCalledTimes(2);
  });

  it("does not report being seen with nothing unread", () => {
    const onSeen = vi.fn();
    setup({ unread: 0, onSeen });

    show(1);

    expect(onSeen).not.toHaveBeenCalled();
  });
});

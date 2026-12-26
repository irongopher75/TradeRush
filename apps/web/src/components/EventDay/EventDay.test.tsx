import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventDay } from "./EventDay";

const strips = (container: HTMLElement) => [...container.querySelectorAll("[data-strip]")];
const filled = (container: HTMLElement) => container.querySelectorAll("[data-filled]").length;

/** Where the day stands in a window 1000 pixels tall. */
function scrollTo(container: HTMLElement, top: number) {
  const day = container.querySelector("[data-day]")!;
  day.getBoundingClientRect = () => ({ top, height: 400 }) as DOMRect;
  act(() => window.dispatchEvent(new Event("scroll")));
}

describe("EventDay", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("draws the schedule to scale: a block for every 3 minutes, breaks outlined", () => {
    const { container } = render(<EventDay />);
    expect(strips(container).map((strip) => strip.children.length)).toEqual([20, 4, 20, 4, 20]);
    const first = [...strips(container)[0]!.children];
    expect(first.flatMap((block, i) => (block.hasAttribute("data-break") ? [i] : []))).toEqual([
      6, 13,
    ]);
    expect(screen.getAllByText("12 minute interval")).toHaveLength(2);
  });

  it("says what opens in each session, in the words of the real rules", () => {
    render(<EventDay />);
    const third = screen.getByRole("heading", { name: "Session 3" }).parentElement!;
    expect(
      within(third).getByText("Up to ₹1,00,000 from the organizers, at 2% interest."),
    ).toBeInTheDocument();
    expect(within(third).getByText(/up to ₹50,000/)).toBeInTheDocument();
    expect(
      within(third).getByText(/^Up to 5 teams join during a break and trade one shared account\./),
    ).toBeInTheDocument();
  });

  it("fills as the visitor scrolls past it", () => {
    vi.stubGlobal("innerHeight", 1000);
    const { container } = render(<EventDay />);
    scrollTo(container, 900);
    expect(filled(container)).toBe(0);
    scrollTo(container, 560);
    expect(filled(container)).toBe(34);
    scrollTo(container, -300);
    expect(filled(container)).toBe(68);
  });

  it("is simply full for someone who asked for less motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { container } = render(<EventDay />);
    scrollTo(container, 900);
    expect(filled(container)).toBe(68);
  });
});

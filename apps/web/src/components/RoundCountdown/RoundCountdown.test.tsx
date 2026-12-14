import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED_MESSAGE, type RoundBroadcast } from "@trade-rush/shared";
import type { ParticipantRound } from "../../store/participantRoundStore";
import { RoundCountdown } from "./RoundCountdown";

const round = (patch: Partial<RoundBroadcast> = {}): ParticipantRound => ({
  phase: "running",
  label: "Session 2, block 1",
  remainingMs: 90_000,
  session: 2,
  unlocked: [],
  receivedAt: Date.now(),
  ...patch,
});
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const status = () => document.querySelector('[aria-live="polite"]')!;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RoundCountdown", () => {
  it("shows the step label and the time left, counting down on its own", () => {
    render(<RoundCountdown round={round()} />);
    expect(status()).toHaveTextContent("Session 2, block 1");
    expect(screen.getByText("1:30")).toHaveAttribute("data-figure");

    pass(1_000);
    expect(screen.getByText("1:29")).toBeInTheDocument();
    pass(29_000);
    expect(screen.getByText("1:00")).toBeInTheDocument();
  });

  it("works from the time the message arrived, so late ticks do not add up", () => {
    render(<RoundCountdown round={round()} />);
    // A tab in the background: the clock moves on and no timer runs.
    vi.setSystemTime(Date.now() + 40_000);
    pass(250);
    expect(screen.getByText("0:50")).toBeInTheDocument();
  });

  it("takes the server's figure from each new message", () => {
    const { rerender } = render(<RoundCountdown round={round()} />);
    pass(10_000);
    rerender(<RoundCountdown round={round({ remainingMs: 300_000 })} />);
    expect(screen.getByText("5:00")).toBeInTheDocument();
  });

  it("never counts below nothing", () => {
    render(<RoundCountdown round={round({ remainingMs: 1_000 })} />);
    pass(5_000);
    expect(screen.getByText("0:00")).toBeInTheDocument();
  });

  it("stands still and says so while paused", () => {
    render(<RoundCountdown round={round({ phase: "paused" })} />);
    expect(status()).toHaveTextContent("Paused");
    pass(10_000);
    expect(screen.getByText("1:30")).toBeInTheDocument();
  });

  it("says the market has closed when the round has ended, with no clock", () => {
    render(<RoundCountdown round={round({ phase: "ended", label: "Closing bell", remainingMs: 0 })} />);
    expect(status()).toHaveTextContent(CLOSED_MESSAGE);
    expect(screen.queryByText(/\d:\d\d/)).not.toBeInTheDocument();
  });

  it("shows no words before the round starts, keeping the same place on screen", () => {
    const { container, rerender } = render(<RoundCountdown round={null} />);
    const place = container.firstElementChild;
    expect(place).toBeInTheDocument();
    expect(place).toHaveTextContent("");

    rerender(<RoundCountdown round={round({ phase: "waiting", label: "", remainingMs: 0 })} />);
    expect(place).toHaveTextContent("");

    rerender(<RoundCountdown round={round()} />);
    expect(container.firstElementChild).toBe(place);
    expect(status()).toHaveTextContent("Session 2, block 1");
  });
});

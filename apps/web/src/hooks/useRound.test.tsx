import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoundBroadcast } from "@trade-rush/shared";
import { applyRound, resetRound } from "../store/roundStore";
import { useRound } from "./useRound";

const running: RoundBroadcast = {
  phase: "running",
  label: "Session 1, block 1",
  remainingMs: 60_000,
  session: 1,
  unlocked: [],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetRound();
  vi.useRealTimers();
});

describe("useRound", () => {
  it("has no round until the server speaks", () => {
    const { result } = renderHook(() => useRound());

    expect(result.current).toEqual({ round: null, timeLeftMs: 0 });
  });

  it("ticks down between messages, and starts again from each one", () => {
    const { result } = renderHook(() => useRound());

    act(() => applyRound(running));
    expect(result.current.timeLeftMs).toBe(60_000);
    act(() => void vi.advanceTimersByTime(5_000));
    expect(result.current.timeLeftMs).toBe(55_000);
    act(() => applyRound({ ...running, remainingMs: 90_000 }));
    expect(result.current.timeLeftMs).toBe(90_000);
  });

  it("stands still when not running, and never goes below zero", () => {
    const { result } = renderHook(() => useRound());

    act(() => applyRound({ ...running, phase: "paused" }));
    act(() => void vi.advanceTimersByTime(5_000));
    expect(result.current.timeLeftMs).toBe(60_000);
    act(() => applyRound({ ...running, remainingMs: 1_000 }));
    act(() => void vi.advanceTimersByTime(5_000));
    expect(result.current.timeLeftMs).toBe(0);
  });
});

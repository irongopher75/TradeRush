import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNow } from "./useNow";

beforeEach(() => {
  vi.useFakeTimers({ now: 1000 });
});
afterEach(() => vi.useRealTimers());

describe("useNow", () => {
  it("ticks every interval while active", () => {
    const { result } = renderHook(() => useNow(true));
    expect(result.current).toBe(1000);
    act(() => void vi.advanceTimersByTime(1000));
    expect(result.current).toBe(2000);
    act(() => void vi.advanceTimersByTime(3000));
    expect(result.current).toBe(5000);
  });

  it("stops ticking when inactive, and catches up at once when active again", () => {
    const { result, rerender } = renderHook(({ active }) => useNow(active), {
      initialProps: { active: true },
    });
    rerender({ active: false });
    act(() => void vi.advanceTimersByTime(5000));
    expect(result.current).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);

    rerender({ active: true });
    expect(result.current).toBe(6000);
  });

  it("takes its own interval", () => {
    const { result } = renderHook(() => useNow(true, 250));
    act(() => void vi.advanceTimersByTime(250));
    expect(result.current).toBe(1250);
  });
});

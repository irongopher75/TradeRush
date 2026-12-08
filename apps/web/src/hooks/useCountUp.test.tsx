import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCountUp } from "./useCountUp";

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

function counting(first: number | null) {
  const hook = renderHook(({ value }) => useCountUp(value), { initialProps: { value: first } });
  return {
    shown: () => hook.result.current,
    update: (value: number | null) => hook.rerender({ value }),
  };
}

beforeEach(() => {
  // The defaults leave the clock the count is timed by running in real time.
  vi.useFakeTimers({
    toFake: [
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "setTimeout",
      "clearTimeout",
    ],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useCountUp", () => {
  it("shows the first value at once, however late it arrives", () => {
    const count = counting(null);
    expect(count.shown()).toBeNull();

    wait(5000);
    count.update(100000);

    expect(count.shown()).toBe(100000);
  });

  it("counts toward a change that follows the first value closely", () => {
    const count = counting(null);
    count.update(100000);
    count.update(101400);

    expect(count.shown()).toBe(100000);
    wait(2000);
    expect(count.shown()).toBe(101400);
  });

  it("counts toward a later change and ends exactly on it", () => {
    const count = counting(100000);
    wait(3000);
    count.update(100000.3);
    expect(count.shown()).toBe(100000);

    wait(200);
    expect(count.shown()).toBeGreaterThan(100000);
    expect(count.shown()).toBeLessThan(100000.3);

    wait(2000);
    expect(count.shown()).toBe(100000.3);
  });

  it("counts down too", () => {
    const count = counting(100000);
    wait(3000);
    count.update(99000);
    wait(200);
    expect(count.shown()).toBeLessThan(100000);
    expect(count.shown()).toBeGreaterThan(99000);

    wait(2000);
    expect(count.shown()).toBe(99000);
  });

  it("turns toward a newer value from where it has got to", () => {
    const count = counting(100000);
    wait(3000);
    count.update(110000);
    wait(200);
    const reached = count.shown()!;
    count.update(120000);
    expect(count.shown()).toBe(reached);

    wait(2000);
    expect(count.shown()).toBe(120000);
  });

  it("ends on the old value when the change is undone mid-count", () => {
    const count = counting(100000);
    wait(3000);
    count.update(110000);
    count.update(100000);
    wait(2000);

    expect(count.shown()).toBe(100000);
  });

  it("still lands on the value when the browser stops giving frames", () => {
    const count = counting(100000);
    wait(3000);
    vi.stubGlobal("requestAnimationFrame", () => 0);
    count.update(110000);
    wait(2000);

    expect(count.shown()).toBe(110000);
  });

  it("forgets the old figure once there is no value", () => {
    const count = counting(100000);
    wait(3000);
    count.update(null);
    expect(count.shown()).toBeNull();
    count.update(90000);

    expect(count.shown()).toBe(90000);
  });

  it("does not count when reduced motion is asked for", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    const count = counting(100000);
    wait(3000);
    count.update(110000);

    expect(count.shown()).toBe(110000);
  });
});

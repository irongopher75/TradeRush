import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FLASH_MS } from "../lib/motion";
import { useFlash } from "./useFlash";

function flashing(value: number, of?: string) {
  const hook = renderHook((props) => useFlash(props.value, props.of), {
    initialProps: { value, of },
  });
  return {
    flash: () => hook.result.current,
    update: (next: number, nextOf = of) => hook.rerender({ value: next, of: nextOf }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useFlash", () => {
  it("stays quiet on the first value", () => {
    expect(flashing(200).flash().direction).toBeUndefined();
  });

  it("flashes the way the value moved, afresh on every move", () => {
    const price = flashing(200);
    price.update(201);
    const first = price.flash();
    expect(first.direction).toBe("up");

    price.update(202);
    expect(price.flash().direction).toBe("up");
    expect(price.flash().count).not.toBe(first.count);

    price.update(199);
    expect(price.flash().direction).toBe("down");
  });

  it("does not read a switch to another subject as a move", () => {
    const price = flashing(200, "nexora");
    price.update(210);
    price.update(90, "crest");
    expect(price.flash().direction).toBeUndefined();

    price.update(91, "crest");
    expect(price.flash().direction).toBe("up");
  });

  // An element hidden and shown again replays its animation, so the mark must not linger.
  it("forgets a move once its flash is over, timing each move afresh", () => {
    vi.useFakeTimers();
    const price = flashing(200);
    price.update(201);
    act(() => vi.advanceTimersByTime(FLASH_MS - 1));
    price.update(202);
    act(() => vi.advanceTimersByTime(FLASH_MS - 1));
    expect(price.flash().direction).toBe("up");
    const { count } = price.flash();

    act(() => vi.advanceTimersByTime(1));

    expect(price.flash()).toEqual({ direction: undefined, count });
  });

  it("is off when reduced motion is asked for", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const price = flashing(200);
    price.update(201);

    expect(price.flash().direction).toBeUndefined();
  });
});

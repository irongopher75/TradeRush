import { useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../lib/motion";

/**
 * Right after the first value, recent trades arrive and correct a value worked out from opening
 * prices. Nothing was gained or lost, so changes this early are not counted.
 */
const SETTLE_MS = 1500;
const COUNT_MS = 600;

/** `value`, counted up or down to when it changes. Always comes to rest on `value` itself. */
export function useCountUp(value: number | null): number | null {
  const [shown, setShown] = useState(value);
  /** The same figure as `shown`, readable by the effect that moves it. */
  const reached = useRef<number | null>(null);
  const firstAt = useRef<number | null>(null);

  useLayoutEffect(() => {
    const show = (figure: number | null) => {
      reached.current = figure;
      setShown(figure);
    };
    if (value === null) {
      firstAt.current = null;
      show(null);
      return;
    }
    firstAt.current ??= performance.now();
    const from = reached.current;
    const settling = performance.now() - firstAt.current < SETTLE_MS;
    if (from === null || from === value || settling || prefersReducedMotion()) {
      show(value);
      return;
    }

    let startedAt: number | undefined;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(backstop);
    };
    const land = () => {
      stop();
      show(value);
    };
    // Browsers hold back frames at times, and a figure must not be left part way.
    const backstop = setTimeout(land, COUNT_MS * 2);
    frame = requestAnimationFrame(function step(now) {
      startedAt ??= now;
      const done = (now - startedAt) / COUNT_MS;
      if (done >= 1) return land();
      // Fast at first, easing into the new figure.
      show(from + (value - from) * (1 - (1 - done) ** 3));
      frame = requestAnimationFrame(step);
    });
    return stop;
  }, [value]);

  return value === null ? null : (shown ?? value);
}

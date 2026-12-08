import { useState } from "react";
import { prefersReducedMotion } from "../lib/motion";

/**
 * Which way `value` last moved, to be put on an element as `data-flash`. Give that element
 * `key={count}` so each move replays the flash. A change of `subject` is not a move.
 */
export function useFlash(value: number, subject?: string) {
  const [last, setLast] = useState({
    value,
    subject,
    direction: undefined as "up" | "down" | undefined,
    count: 0,
  });

  if (value !== last.value || subject !== last.subject) {
    const moved = subject === last.subject;
    setLast({
      value,
      subject,
      direction: moved ? (value > last.value ? "up" : "down") : undefined,
      count: last.count + 1,
    });
  }

  return {
    direction: prefersReducedMotion() ? undefined : last.direction,
    count: last.count,
  };
}

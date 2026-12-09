import { useEffect, useState } from "react";
import { FLASH_MS, prefersReducedMotion } from "../lib/motion";

/**
 * Which way `value` last moved, to be put on an element as `data-flash`. Give that element
 * `key={count}` so each move replays the flash. A change of `subject` is not a move, and neither
 * is a value arriving where there was none.
 */
export function useFlash(value: number | null, subject?: string) {
  const [last, setLast] = useState({
    value,
    subject,
    direction: undefined as "up" | "down" | undefined,
    count: 0,
  });

  if (value !== last.value || subject !== last.subject) {
    const moved = subject === last.subject && value !== null && last.value !== null;
    setLast({
      value,
      subject,
      direction: moved ? (value! > last.value! ? "up" : "down") : undefined,
      count: last.count + 1,
    });
  }

  // A timer, not `animationend`: a hidden element runs no animation, yet starts one when it is
  // shown again, which would pass an old move off as new.
  useEffect(() => {
    if (!last.direction) return;
    const timer = setTimeout(() => setLast({ ...last, direction: undefined }), FLASH_MS);
    return () => clearTimeout(timer);
  }, [last]);

  return {
    direction: prefersReducedMotion() ? undefined : last.direction,
    count: last.count,
  };
}

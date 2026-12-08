import { useEffect, useState } from "react";
import { useStore } from "../store/createStore";
import { marketStore } from "../store/marketStore";

/** A save this quick never shows, so a normal order does not flicker. */
export const SHOW_SAVING_AFTER_MS = 400;
const TICK_MS = 200;

/** When a stock started saving, and when the server last expected it saved. */
type Times = Record<string, { since: number; until: number }>;

/** What a stock's badge says, from `useSaving`'s seconds. */
export const savingText = (seconds: number) =>
  seconds > 0 ? `Saving ${seconds}s` : "Saving is delayed";

/**
 * Your stocks whose last order is not saved yet, once that has lasted SHOW_SAVING_AFTER_MS, with
 * the whole seconds left by the server's estimate: 0 once that has run out and it is still saving.
 */
export function useSaving(): Record<string, number> {
  const saving = useStore(marketStore, (state) => state.portfolio?.saving);
  const [seen, setSeen] = useState<{ from?: Record<string, number>; times: Times }>({ times: {} });
  const [now, setNow] = useState(Date.now);

  // Brought up to date as each report arrives, keeping when each stock started.
  if (seen.from !== saving) {
    const at = Date.now();
    const times: Times = {};
    for (const [stockId, waitMs] of Object.entries(saving ?? {})) {
      times[stockId] = { since: seen.times[stockId]?.since ?? at, until: at + waitMs };
    }
    setSeen({ from: saving, times });
  }

  const counting = Object.keys(seen.times).length > 0;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [counting]);

  const shown: Record<string, number> = {};
  for (const [stockId, { since, until }] of Object.entries(seen.times)) {
    if (now - since >= SHOW_SAVING_AFTER_MS) shown[stockId] = Math.max(0, Math.ceil((until - now) / 1000));
  }
  return shown;
}

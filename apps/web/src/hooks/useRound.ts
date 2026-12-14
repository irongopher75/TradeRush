import { useMemo } from "react";
import type { RoundBroadcast } from "@trade-rush/shared";
import { useStore } from "../store/createStore";
import { roundStore } from "../store/roundStore";
import { useNow } from "./useNow";

/**
 * The time left in a step, ticked down on this device since `source` (the message that carried
 * `remainingMs`) arrived, so each new message corrects it. Stands still unless `ticking`.
 */
export function useTimeLeft(source: object | null, remainingMs: number, ticking: boolean): number {
  const receivedAt = useMemo(() => Date.now(), [source]);
  const now = useNow(ticking, 250);
  return ticking ? Math.max(0, remainingMs - Math.max(0, now - receivedAt)) : remainingMs;
}

/** The round as every socket is told it, with its time left ticking while it runs. */
export function useRound(): { round: RoundBroadcast | null; timeLeftMs: number } {
  const round = useStore(roundStore, (stored) => stored);
  const timeLeftMs = useTimeLeft(round, round?.remainingMs ?? 0, round?.phase === "running");
  return { round, timeLeftMs };
}

import { FEATURE_OPENS_IN, lockedMessage, type FeatureKey, type RoundBroadcast } from "@trade-rush/shared";
import { createStore } from "./createStore";

/** The server's latest `round:state`; null until it speaks. The organizer reads its own snapshot instead. */
export const roundStore = createStore<RoundBroadcast | null>(null);

export const applyRound = (round: RoundBroadcast) => roundStore.set(() => round);

export const resetRound = () => roundStore.set(() => null);

/** The server's refusal of a feature the round has not opened yet, if it is locked now. */
export function lockedReason(round: Pick<RoundBroadcast, "phase" | "unlocked"> | null, feature: FeatureKey): string | undefined {
  if (round?.phase !== "running" && round?.phase !== "paused") return undefined;
  return round.unlocked.includes(feature) ? undefined : lockedMessage(feature, FEATURE_OPENS_IN[feature]);
}

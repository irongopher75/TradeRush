import { lockedMessage, type FeatureKey, type RoundBroadcast } from "@trade-rush/shared";
import { createStore } from "./createStore";

/** The server's last word on the round, with this device's time when it came. */
export type ParticipantRound = RoundBroadcast & { receivedAt: number };

export const participantRoundStore = createStore<ParticipantRound | null>(null);

export const applyRound = (round: RoundBroadcast) =>
  participantRoundStore.set(() => ({ ...round, receivedAt: Date.now() }));

export const resetRound = () => participantRoundStore.set(() => null);

/** The session each feature refused on this screen opens in, as the server's own table has it. */
const OPENS_IN = { loans: 3, shorting: 3 } as const satisfies Partial<Record<FeatureKey, 2 | 3>>;

/** The server's refusal of a feature the round has not opened yet, if it is locked now. */
export function lockedReason(
  round: ParticipantRound | null,
  feature: keyof typeof OPENS_IN,
): string | undefined {
  if (round?.phase !== "running" && round?.phase !== "paused") return undefined;
  return round.unlocked.includes(feature) ? undefined : lockedMessage(feature, OPENS_IN[feature]);
}

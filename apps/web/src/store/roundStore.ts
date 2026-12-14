import type { RoundBroadcast } from "@trade-rush/shared";
import { createStore } from "./createStore";

/** The server's latest `round:state`; null until it speaks. The organizer reads its own snapshot instead. */
export const roundStore = createStore<RoundBroadcast | null>(null);

export const applyRound = (round: RoundBroadcast) => roundStore.set(() => round);

export const resetRound = () => roundStore.set(() => null);

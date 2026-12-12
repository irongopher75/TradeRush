import type { OrganizerState } from "@trade-rush/shared";
import { createStore } from "./createStore";

export type OrganizerConnection = "connecting" | "connected" | "offline";

export interface OrganizerStoreState {
  /** Null until the first `admin:state`; the last one stays while offline. */
  state: OrganizerState | null;
  connection: OrganizerConnection;
}

const EMPTY: OrganizerStoreState = { state: null, connection: "connecting" };

export const organizerStore = createStore(EMPTY);

export const resetOrganizer = () => organizerStore.set(() => EMPTY);

export const applyOrganizerState = (state: OrganizerState) =>
  organizerStore.set((current) => ({ ...current, state }));

export const setConnection = (connection: OrganizerConnection) =>
  organizerStore.set((current) => (current.connection === connection ? current : { ...current, connection }));

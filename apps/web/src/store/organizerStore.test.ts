import { afterEach, describe, expect, it } from "vitest";
import type { OrganizerState } from "@trade-rush/shared";
import { applyOrganizerState, organizerStore, resetOrganizer, setConnection } from "./organizerStore";

const state: OrganizerState = {
  tradingOpen: false,
  onBreak: false,
  marginOn: true,
  botsOn: true,
  bots: [],
  registrationOpen: true,
  unsaved: 0,
  round: { phase: "waiting", stepIndex: 0, step: null, next: null, remainingMs: 0, session: null, unlocked: [], interestDue: false, overrideAllowed: false },
  halts: { halts: [], serverNow: 1 },
  teams: [],
  groups: [],
  result: null,
};

afterEach(resetOrganizer);

describe("organizerStore", () => {
  it("has no state and is connecting until the server speaks", () => {
    expect(organizerStore.get()).toEqual({ state: null, connection: "connecting" });
  });

  it("keeps the latest snapshot and the connection, and empties on reset", () => {
    applyOrganizerState(state);
    setConnection("connected");
    expect(organizerStore.get()).toEqual({ state, connection: "connected" });
    resetOrganizer();
    expect(organizerStore.get()).toEqual({ state: null, connection: "connecting" });
  });

  it("keeps the last snapshot on screen while offline", () => {
    applyOrganizerState(state);
    setConnection("offline");
    expect(organizerStore.get().state).toBe(state);
  });
});

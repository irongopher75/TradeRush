import { beforeEach, describe, expect, it } from "vitest";
import type { RoundBroadcast } from "@trade-rush/shared";
import { applyRound, lockedReason, resetRound, roundStore } from "./roundStore";

const running: RoundBroadcast = {
  phase: "running",
  label: "Session 1, block 1",
  remainingMs: 60_000,
  session: 1,
  unlocked: [],
};

beforeEach(resetRound);

describe("roundStore", () => {
  it("keeps the latest round, and empties", () => {
    applyRound(running);
    expect(roundStore.get()).toEqual(running);
    resetRound();
    expect(roundStore.get()).toBeNull();
  });

  it("gives the server's locked message while a running or paused round has not opened a feature", () => {
    expect(lockedReason(running, "loans")).toBe("Loans are not available until Session 3.");
    expect(lockedReason({ ...running, phase: "paused" }, "shorting")).toBe(
      "Short selling is not available until Session 3.",
    );
    expect(lockedReason(running, "rumours")).toBe("Rumours are not available until Session 2.");
  });

  it("locks nothing before the round, after it, or once the feature is open", () => {
    expect(lockedReason(null, "loans")).toBeUndefined();
    expect(lockedReason({ ...running, phase: "waiting" }, "loans")).toBeUndefined();
    expect(lockedReason({ ...running, phase: "ended" }, "loans")).toBeUndefined();
    expect(lockedReason({ ...running, unlocked: ["loans"] }, "loans")).toBeUndefined();
  });
});

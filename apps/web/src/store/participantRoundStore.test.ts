import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RoundBroadcast } from "@trade-rush/shared";
import { applyRound, lockedReason, participantRoundStore, resetRound } from "./participantRoundStore";

const running: RoundBroadcast = {
  phase: "running",
  label: "Session 1, block 1",
  remainingMs: 60_000,
  session: 1,
  unlocked: [],
};

beforeEach(resetRound);

describe("participantRoundStore", () => {
  it("keeps the latest round with the time it arrived, and empties", () => {
    vi.spyOn(Date, "now").mockReturnValueOnce(5_000);
    applyRound(running);
    expect(participantRoundStore.get()).toEqual({ ...running, receivedAt: 5_000 });
    resetRound();
    expect(participantRoundStore.get()).toBeNull();
    vi.restoreAllMocks();
  });

  it("gives the server's locked message while a running or paused round has not opened a feature", () => {
    const at = { ...running, receivedAt: 0 };
    expect(lockedReason(at, "loans")).toBe("Loans are not available until Session 3.");
    expect(lockedReason({ ...at, phase: "paused" }, "shorting")).toBe(
      "Short selling is not available until Session 3.",
    );
  });

  it("locks nothing before the round, after it, or once the feature is open", () => {
    const at = { ...running, receivedAt: 0 };
    expect(lockedReason(null, "loans")).toBeUndefined();
    expect(lockedReason({ ...at, phase: "waiting" }, "loans")).toBeUndefined();
    expect(lockedReason({ ...at, phase: "ended" }, "loans")).toBeUndefined();
    expect(lockedReason({ ...at, unlocked: ["loans"] }, "loans")).toBeUndefined();
  });
});

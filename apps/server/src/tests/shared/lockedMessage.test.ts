import { describe, expect, it } from "vitest";
import { BORROW_CLOSED, BREAK_MESSAGE, CLOSED_MESSAGE, FEATURE_OPENS_IN, lockedMessage, type FeatureKey } from "@trade-rush/shared";

const FEATURES: FeatureKey[] = ["rumours", "dividends", "loans", "shorting", "mergers"];

describe("lockedMessage", () => {
  it("names the feature and the session", () => {
    expect(lockedMessage("shorting", 3)).toBe("Short selling is not available until Session 3.");
    expect(lockedMessage("rumours", 2)).toBe("Rumours are not available until Session 2.");
  });

  it("never equals another refusal message", () => {
    const others = [BREAK_MESSAGE, BORROW_CLOSED, CLOSED_MESSAGE];
    for (const feature of FEATURES) {
      for (const session of [2, 3] as const) {
        const message = lockedMessage(feature, session);
        expect(others).not.toContain(message);
        expect(message).not.toMatch(/halted|rate|margin is off/i);
      }
    }
  });

  it("has the one table of the session each feature opens in", () => {
    expect(FEATURE_OPENS_IN).toEqual({ rumours: 2, dividends: 2, loans: 3, shorting: 3, mergers: 3 });
  });
});

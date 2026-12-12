import { describe, expect, it } from "vitest";
import type { RoundStep } from "@trade-rush/shared";
import { featuresFor, interestDueAt, isUnlocked, unlockSession } from "./features.js";

const step = (kind: RoundStep["kind"], session: RoundStep["session"]): RoundStep => ({ kind, session, label: "x", durationMs: 1 });

describe("featuresFor", () => {
  it("opens nothing in session 1 and before the round", () => {
    expect(featuresFor(1)).toEqual([]);
    expect(featuresFor(null)).toEqual([]);
  });
  it("opens rumours and dividends in session 2", () => {
    expect(featuresFor(2)).toEqual(["rumours", "dividends"]);
  });
  it("adds loans, shorting and mergers in session 3", () => {
    expect(featuresFor(3)).toEqual(["rumours", "dividends", "loans", "shorting", "mergers"]);
  });
});

describe("isUnlocked", () => {
  it("follows the session table", () => {
    expect(isUnlocked("shorting", 2, new Set())).toBe(false);
    expect(isUnlocked("shorting", 3, new Set())).toBe(true);
    expect(isUnlocked("rumours", 2, new Set())).toBe(true);
    expect(isUnlocked("rumours", 1, new Set())).toBe(false);
  });
  it("an override opens a feature in any session, including before the round", () => {
    expect(isUnlocked("shorting", 1, new Set(["shorting"]))).toBe(true);
    expect(isUnlocked("shorting", null, new Set(["shorting"]))).toBe(true);
    expect(isUnlocked("loans", 1, new Set(["shorting"]))).toBe(false);
  });
});

describe("unlockSession", () => {
  it("says which session opens each feature", () => {
    expect(unlockSession("dividends")).toBe(2);
    expect(unlockSession("mergers")).toBe(3);
  });
});

describe("interestDueAt", () => {
  it("is true only for a session 3 break", () => {
    expect(interestDueAt(step("break", 3))).toBe(true);
    expect(interestDueAt(step("block", 3))).toBe(false);
    expect(interestDueAt(step("break", 2))).toBe(false);
    expect(interestDueAt(step("break", 1))).toBe(false);
    expect(interestDueAt(step("intermission", 3))).toBe(false);
  });
});

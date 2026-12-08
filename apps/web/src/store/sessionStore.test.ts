import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@trade-rush/shared";

const KEY = "trade-rush.session";
const session: Session = { token: "t1", teamName: "Bulls", role: "participant" };

/** The store reads storage once, when first imported. */
async function load() {
  vi.resetModules();
  return import("./sessionStore");
}

beforeEach(() => localStorage.clear());

describe("sessionStore", () => {
  it("keeps the session across a page reload", async () => {
    (await load()).sessionStore.set(() => session);
    expect((await load()).sessionStore.get()).toEqual(session);
  });

  it("removes it from storage on logout", async () => {
    const { sessionStore, logout } = await load();
    sessionStore.set(() => session);
    logout();
    expect(sessionStore.get()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("starts logged out when the stored value is unreadable", async () => {
    localStorage.setItem(KEY, "{not json");
    expect((await load()).sessionStore.get()).toBeNull();
  });

  it.each([
    ["a number", 5],
    ["a string", "t1"],
    ["an empty list", []],
    ["an empty object", {}],
    ["a token that is not a string", { ...session, token: 7 }],
    ["no team name", { token: "t1", role: "participant" }],
    ["an unknown role", { ...session, role: "owner" }],
  ])("starts logged out when the stored value is %s", async (_, stored) => {
    localStorage.setItem(KEY, JSON.stringify(stored));
    expect((await load()).sessionStore.get()).toBeNull();
  });
});

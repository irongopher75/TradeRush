import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizerState } from "@trade-rush/shared";
import { feedStore } from "../store/feedStore";
import { marketStore } from "../store/marketStore";
import { resetOrganizer } from "../store/organizerStore";
import { sessionStore } from "../store/sessionStore";
import { useOrganizer } from "./useOrganizer";

const calls = vi.hoisted(() => ({
  handlers: {} as Record<string, (...args: unknown[]) => void>,
  socket: null as unknown,
  sendAdmin: vi.fn(),
}));
vi.mock("../lib/socketClient", () => ({
  createMarketSocket: vi.fn(() => calls.socket),
  marketSocket: () => calls.socket,
  sendAdmin: calls.sendAdmin,
}));

const snapshot: OrganizerState = {
  tradingOpen: true,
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

beforeEach(() => {
  calls.handlers = {};
  calls.socket = {
    connected: false,
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => (calls.handlers[event] = handler)),
    off: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  sessionStore.set(() => ({ token: "t", teamName: "Ops", role: "admin" }));
});
afterEach(() => {
  sessionStore.set(() => null);
  vi.clearAllMocks();
});

describe("useOrganizer", () => {
  it("has no state until the first admin:state, and connects with the session token", () => {
    const { result } = renderHook(() => useOrganizer());
    expect(result.current.state).toBeNull();
    expect(result.current.connection).toBe("connecting");
    expect((calls.socket as { connect: () => void }).connect).toHaveBeenCalled();
    act(() => calls.handlers["admin:state"]!(snapshot));
    expect(result.current.state).toBe(snapshot);
  });

  it("follows the connection", () => {
    const { result } = renderHook(() => useOrganizer());
    act(() => calls.handlers.connect!());
    expect(result.current.connection).toBe("connected");
    act(() => calls.handlers.disconnect!());
    expect(result.current.connection).toBe("offline");
  });

  it("feeds the news feed and halts the way a participant's socket does", () => {
    renderHook(() => useOrganizer());
    act(() => {
      calls.handlers["feed:recent"]!([{ id: "n1" }]);
      calls.handlers["halts:recent"]!({ halts: [{ stockId: "s" }], serverNow: 5 });
      calls.handlers["market:status"]!({ tradingOpen: true });
    });
    expect(feedStore.get().items).toEqual([{ id: "n1" }]);
    expect(Object.keys(marketStore.get().halts)).toEqual(["s"]);
    expect(marketStore.get().tradingOpen).toBe(true);
  });

  it("holds pending while an action is awaited, and passes the answer back", async () => {
    let answer!: (value: unknown) => void;
    calls.sendAdmin.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => useOrganizer());
    let done!: Promise<unknown>;
    act(() => {
      done = result.current.send("admin:open", {});
    });
    expect(result.current.pending).toBe(true);
    expect(calls.sendAdmin).toHaveBeenCalledWith(calls.socket, "admin:open", {});
    await act(async () => {
      answer({ ok: true, done: "Open." });
      await done;
    });
    expect(result.current.pending).toBe(false);
    await expect(done).resolves.toEqual({ ok: true, done: "Open." });
  });

  it("empties everything on leaving", () => {
    const { unmount } = renderHook(() => useOrganizer());
    act(() => calls.handlers["admin:state"]!(snapshot));
    unmount();
    expect((calls.socket as { disconnect: () => void }).disconnect).toHaveBeenCalled();
    resetOrganizer();
  });
});

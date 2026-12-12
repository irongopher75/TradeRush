import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyGroup, defaultGroup, resetMarket } from "../store/marketStore";
import { sessionStore } from "../store/sessionStore";
import { useGroup } from "./useGroup";

const calls = vi.hoisted(() => ({
  socket: { id: "s" } as unknown,
  inviteToGroup: vi.fn(),
  respondToInvite: vi.fn(),
  splitGroup: vi.fn(),
}));
vi.mock("../lib/socketClient", () => ({
  marketSocket: () => calls.socket,
  inviteToGroup: calls.inviteToGroup,
  respondToInvite: calls.respondToInvite,
  splitGroup: calls.splitGroup,
}));

beforeEach(() => {
  sessionStore.set(() => ({ token: "t", teamName: "Alpha", role: "participant" }));
  calls.socket = { id: "s" };
});
afterEach(() => {
  resetMarket();
  sessionStore.set(() => null);
  vi.clearAllMocks();
});

describe("useGroup", () => {
  it("is a team on its own until the server speaks, then follows the server", () => {
    const { result } = renderHook(() => useGroup());
    expect(result.current.group).toEqual(defaultGroup("Alpha"));
    const state = { ...defaultGroup("Beta"), isCaptain: false };
    act(() => applyGroup(state));
    expect(result.current.group).toEqual(state);
  });

  it("holds pending while a call is awaited, then clears it", async () => {
    let answer!: (value: unknown) => void;
    calls.inviteToGroup.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => useGroup());
    let done!: Promise<unknown>;
    act(() => {
      done = result.current.invite("Beta");
    });
    expect(result.current.pending).toBe(true);
    expect(calls.inviteToGroup).toHaveBeenCalledWith(calls.socket, { teamName: "Beta" });
    await act(async () => {
      answer({ ok: true, done: "Sent." });
      await done;
    });
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("keeps the failure until the next call starts", async () => {
    calls.respondToInvite.mockResolvedValueOnce({ ok: false, error: "Nope." });
    calls.respondToInvite.mockResolvedValueOnce({ ok: true, done: "Joined." });
    const { result } = renderHook(() => useGroup());
    await act(() => result.current.respond("i1", true));
    expect(result.current.error).toBe("Nope.");
    expect(calls.respondToInvite).toHaveBeenCalledWith(calls.socket, { inviteId: "i1", accept: true });
    await act(() => result.current.respond("i1", true));
    expect(result.current.error).toBeNull();
  });

  it("sends each split with a fresh request id", async () => {
    calls.splitGroup.mockResolvedValue({ ok: true, done: "Split." });
    const { result } = renderHook(() => useGroup());
    await act(() => result.current.split());
    await act(() => result.current.split());
    const [first, second] = calls.splitGroup.mock.calls.map(([, payload]) => payload.requestId);
    expect(first).toBeTruthy();
    expect(first).not.toBe(second);
  });

  it("reports offline when there is no socket", async () => {
    calls.socket = null;
    const { result } = renderHook(() => useGroup());
    await act(() => result.current.split());
    expect(result.current.error).toBe("You are offline. Nothing was sent.");
    expect(calls.splitGroup).not.toHaveBeenCalled();
  });
});

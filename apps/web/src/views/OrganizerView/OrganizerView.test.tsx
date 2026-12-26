import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED_MESSAGE, type Company, type OrganizerState } from "@trade-rush/shared";
import { useOrganizer } from "../../hooks/useOrganizer";
import { ApiError, apiClient } from "../../lib/apiClient";
import { ADMIN_LOST } from "../../lib/socketClient";
import { sessionStore } from "../../store/sessionStore";
import { OrganizerView } from "./OrganizerView";

vi.mock("../../hooks/useOrganizer", () => ({ useOrganizer: vi.fn() }));

const companies: Company[] = [
  { id: "s1", symbol: "NEXO", name: "Nexora", sector: "Technology", risk: "high", profile: "", openingPrice: 200 },
];
const state: OrganizerState = {
  tradingOpen: true,
  onBreak: false,
  marginOn: true,
  botsOn: true,
  bots: [],
  registrationOpen: true,
  unsaved: 0,
  round: { phase: "waiting", stepIndex: 0, step: null, next: null, remainingMs: 0, session: null, unlocked: [], interestDue: false, overrideAllowed: false },
  halts: { halts: [], serverNow: 0 },
  teams: [
    { rank: 1, entityId: "e1", name: "Bulls", netValue: 1, cash: 1, debt: 0, ratio: null, inCall: false, group: null, groupValue: null, captain: true, suspended: false },
  ],
  groups: [],
  result: null,
};
const send = vi.fn();

function show(organizer: Partial<ReturnType<typeof useOrganizer>> = {}) {
  vi.mocked(useOrganizer).mockReturnValue({ state, connection: "connected", pending: false, send, ...organizer });
  return render(<OrganizerView />);
}

beforeEach(() => {
  sessionStore.set(() => ({ token: "t1", teamName: "Asha", role: "admin" }));
  vi.spyOn(apiClient, "companies").mockResolvedValue(companies);
});

describe("OrganizerView", () => {
  it("offers the final standings once the closing bell has saved them", () => {
    const { unmount } = show();
    expect(screen.queryByRole("region", { name: "Final standings" })).not.toBeInTheDocument();
    unmount();

    show({ state: { ...state, result: { at: 0, teams: state.teams } } });
    expect(within(screen.getByRole("region", { name: "Final standings" })).getByRole("button", { name: "Download as CSV" })).toBeEnabled();
  });

  it("shows the console with the market and feed side by side, and the teams slot below", async () => {
    show();

    expect(screen.getByRole("heading", { level: 1, name: "Organizer console" })).toBeInTheDocument();
    expect(screen.getByText("Asha")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
    expect(screen.getByText("Market open")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Market" })).toBeInTheDocument();
    expect(await screen.findAllByRole("button", { name: "NEXO" })).toHaveLength(2);
    expect(screen.getByRole("region", { name: "Feed" })).toBeInTheDocument();
    const slot = document.querySelector('[data-slot="teams"]');
    expect(slot).not.toBeNull();
    expect(slot).toHaveTextContent("Bulls");
    expect(apiClient.companies).toHaveBeenCalledWith("t1");
  });

  it.each([
    [0, "All saved"],
    [1, "1 change waiting to save"],
    [342, "342 changes waiting to save"],
  ])("says how many changes are not yet saved: %i", (unsaved, text) => {
    show({ state: { ...state, unsaved } });
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("switches to the bots page and back, keeping the connection and banner", async () => {
    show();
    expect(screen.getByRole("button", { name: "Console" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    expect(screen.getByRole("region", { name: "Market bots" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Market" })).not.toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Console" }));
    expect(screen.getByRole("region", { name: "Market" })).toBeInTheDocument();
  });

  it("says it is connecting and loading until the first state comes", () => {
    show({ state: null, connection: "connecting" });

    expect(screen.getByText("Connecting")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Market" })).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText("Market open")).not.toBeInTheDocument();
  });

  it("keeps the last state while offline, marks it not live, and says so", () => {
    show({ connection: "offline" });

    expect(screen.getByText("Reconnecting")).toBeInTheDocument();
    expect(screen.getByText("Market open")).toBeInTheDocument();
    expect(screen.getAllByText("Not live").length).toBeGreaterThan(0);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Connection lost. This is the last state the server sent, not live. Reconnecting.",
    );
  });

  it("says when the server cannot be reached before any state came", () => {
    show({ state: null, connection: "offline" });

    expect(screen.getByRole("alert")).toHaveTextContent("Cannot reach the server. Reconnecting.");
  });

  it("shows the break banner, and the halts in the bar that stays on screen", () => {
    show({
      state: { ...state, onBreak: true, halts: { halts: [{ stockId: "s1", until: null, reason: "manual" }], serverNow: 0 } },
    });

    expect(screen.getByText("The market is on a break.", { selector: "strong" })).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Market state" })).getByText("1 halted")).toBeInTheDocument();
  });

  it("says when no team has registered yet", () => {
    show({ state: { ...state, tradingOpen: false, teams: [] } });

    expect(screen.getByText("Market not open")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="teams"]')).toHaveTextContent("No team has registered yet.");
  });

  it("says why the companies did not load, and loads them again", async () => {
    vi.mocked(apiClient.companies).mockRejectedValueOnce(new ApiError(0, "Cannot reach the server. Check your connection."));
    show();

    expect(await screen.findByText("Cannot reach the server. Check your connection.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(apiClient.companies).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("group", { name: "Company" })).toBeInTheDocument();
  });

  it("logs out", async () => {
    show();

    await userEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(sessionStore.get()).toBeNull();
  });
});

describe("OrganizerView round", () => {
  it("shows the Round card, whose interest prompt moves focus to the Interest panel", async () => {
    show({
      state: {
        ...state,
        round: {
          phase: "running",
          stepIndex: 1,
          step: { kind: "break", session: 3, block: 1, label: "Session 3, break 1", durationMs: 180_000 },
          next: null,
          remainingMs: 180_000,
          session: 3,
          unlocked: [],
          interestDue: true,
          overrideAllowed: false,
        },
      },
    });

    expect(screen.getByRole("region", { name: "Round" })).toHaveTextContent("Session 3, break 1");
    await userEvent.click(screen.getByRole("button", { name: "Go to Interest" }));

    expect(screen.getByRole("group", { name: "Interest panel" })).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
  });

  it("after the closing bell, says the market has closed instead of inviting merges", () => {
    show({
      state: {
        ...state,
        onBreak: true,
        round: { ...state.round!, phase: "ended" },
      },
    });

    expect(screen.queryByText(/merge into groups/)).not.toBeInTheDocument();
    expect(screen.getByText(CLOSED_MESSAGE, { selector: "strong" })).toBeInTheDocument();
  });
});

describe("OrganizerView stopping the market", () => {
  const running: OrganizerState = {
    ...state,
    round: { ...state.round, phase: "running", session: 1, remainingMs: 60_000 },
  };
  const inPhase = (phase: OrganizerState["round"]["phase"]): OrganizerState => ({ ...running, round: { ...running.round, phase } });
  const stop = () => screen.getByRole("button", { name: "Stop trading" });

  beforeEach(() => void send.mockReset().mockResolvedValue({ ok: true, done: "The round is paused." }));

  it("stops all trading in one press, from the bots page too", async () => {
    show({ state: running });
    await userEvent.click(stop());
    expect(send.mock.calls).toEqual([["round:pause", {}]]);

    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await userEvent.click(stop());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("says trading is stopped once it is, and holds the button without losing the focus", async () => {
    const view = show({ state: running });
    await userEvent.click(stop());
    vi.mocked(useOrganizer).mockReturnValue({ state: inPhase("paused"), connection: "connected", pending: false, send });
    view.rerender(<OrganizerView />);

    expect(screen.getByText("Trading stopped")).toBeInTheDocument();
    expect(stop()).toHaveAttribute("aria-disabled", "true");
    expect(stop()).toHaveFocus();
  });

  it.each(["waiting", "ended"] as const)("has nothing to stop while the round is %s", (phase) => {
    show({ state: inPhase(phase) });
    expect(screen.queryByRole("button", { name: "Stop trading" })).not.toBeInTheDocument();
  });

  it("is held while offline", () => {
    show({ state: running, connection: "offline" });
    expect(stop()).toHaveAttribute("aria-disabled", "true");
  });

  it("says when a stop was refused or could not be confirmed, until the next press", async () => {
    send.mockResolvedValueOnce({ ok: false, error: ADMIN_LOST }).mockResolvedValueOnce({ ok: false, error: "The round is not running." });
    show({ state: running });
    const bar = screen.getByRole("group", { name: "Market state" });

    await userEvent.click(stop());
    expect(bar).toHaveTextContent("Not confirmed.");
    await userEvent.click(stop());
    expect(bar).toHaveTextContent("Refused. The round is not running.");
    await userEvent.click(stop());
    expect(bar).not.toHaveTextContent("Refused.");
  });
});

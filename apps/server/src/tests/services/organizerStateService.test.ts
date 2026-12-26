import { afterEach, describe, expect, it, vi } from "vitest";
import { ORGANIZER_STATE_MS, type OrganizerState, type RoundState } from "@trade-rush/shared";
import { OrganizerStateService } from "../../services/organizerStateService.js";

const ROUND: RoundState = { phase: "waiting", stepIndex: 0, step: null, next: null, remainingMs: 0, session: null, unlocked: [], interestDue: false, overrideAllowed: false };
const RESULT = { at: 1, teams: [] };
const ledger = (id: string, cash: number) => ({ id, cash, debt: 0, holdings: {}, averageCost: {} });

function setup(unsaved: () => number = () => 0) {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  const pushed: OrganizerState[] = [];
  const ledgers = new Map([ledger("a", 500), ledger("b", 0), ledger("c", 0), ledger("g1", 900), ledger("bot", 5_000)].map((e) => [e.id, e]));
  const service = new OrganizerStateService({
    isOpen: () => true,
    onBreak: () => false,
    marginOn: () => true,
    botsOn: () => false,
    bots: () => [],
    registrationOpen: () => true,
    unsaved,
    round: () => ROUND,
    result: () => RESULT,
    halts: () => ({ halts: [], serverNow: Date.now() }),
    roster: () => ({
      teams: [{ id: "a", name: "Ant" }, { id: "b", name: "Bee" }, { id: "c", name: "Cat" }],
      groups: [{ ledger: "g1", name: "Group of Bee", captain: "b", members: [{ entityId: "b", share: 0.6 }, { entityId: "c", share: 0.4 }] }],
    }),
    ledger: (id) => ledgers.get(id),
    priceOf: () => 10,
    inCall: (id) => id === "g1",
    suspended: (id) => id === "a",
    push: (state) => void pushed.push(state),
  });
  return { service, pushed };
}

describe("OrganizerStateService", () => {
  afterEach(() => vi.useRealTimers());

  it("snapshots the switches, the teams and the groups by name", () => {
    const { service } = setup();
    const state = service.snapshot();
    expect(state).toMatchObject({ tradingOpen: true, onBreak: false, marginOn: true, botsOn: false, round: ROUND, result: RESULT });
    expect(state.teams.map((team) => [team.name, team.netValue, team.inCall, team.captain])).toEqual([
      ["Bee", 540, true, true],
      ["Ant", 500, false, false],
      ["Cat", 360, true, false],
    ]);
    expect(state.groups).toEqual([{ captain: "Bee", members: ["Bee", "Cat"] }]);
  });

  it("marks a suspended team in its row", () => {
    const { service } = setup();
    expect(service.snapshot().teams.map((team) => [team.name, team.suspended])).toEqual([
      ["Bee", false],
      ["Ant", true],
      ["Cat", false],
    ]);
  });

  it("keeps pushing while writes are unsaved, until a push shows none", () => {
    let waiting = 3;
    const { service, pushed } = setup(() => waiting);
    service.markDirty();
    vi.advanceTimersByTime(1);
    waiting = 1;
    vi.advanceTimersByTime(ORGANIZER_STATE_MS);
    waiting = 0;
    vi.advanceTimersByTime(ORGANIZER_STATE_MS);
    vi.advanceTimersByTime(10 * ORGANIZER_STATE_MS);
    expect(pushed.map((state) => state.unsaved)).toEqual([3, 1, 0]);
  });

  it("pushes nothing while nothing is dirty", () => {
    const { pushed } = setup();
    vi.advanceTimersByTime(10 * ORGANIZER_STATE_MS);
    expect(pushed).toHaveLength(0);
  });

  it("pushes once, current, for a hundred changes at once, then at most once a second", () => {
    const { service, pushed } = setup();
    for (let i = 0; i < 100; i += 1) service.markDirty();
    vi.advanceTimersByTime(1);
    expect(pushed).toHaveLength(1);
    for (let i = 0; i < 100; i += 1) service.markDirty();
    vi.advanceTimersByTime(ORGANIZER_STATE_MS - 2);
    expect(pushed).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(pushed).toHaveLength(2);
    vi.advanceTimersByTime(10 * ORGANIZER_STATE_MS);
    expect(pushed).toHaveLength(2);
  });

  it("pushes a change made while the last push was recent, and nothing after stop", () => {
    const { service, pushed } = setup();
    service.markDirty();
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(3 * ORGANIZER_STATE_MS);
    service.markDirty();
    vi.advanceTimersByTime(1);
    expect(pushed).toHaveLength(2);
    service.markDirty();
    service.stop();
    vi.advanceTimersByTime(5 * ORGANIZER_STATE_MS);
    expect(pushed).toHaveLength(2);
  });
});

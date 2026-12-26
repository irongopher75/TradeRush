import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOSED_MESSAGE, PAUSED_MESSAGE, ROUND_WAITING_MESSAGE, lockedMessage, type FeatureKey, type TeamRow } from "@trade-rush/shared";
import { OrderRejected } from "../../domain/engine/rejection.js";
import { FeedRejected } from "../../domain/market/news.js";
import { buildSchedule, type RoundConfig } from "../../domain/rounds/roundStateMachine.js";
import { GroupService } from "../../services/groupService.js";
import { RequestMemory } from "../../services/requestMemory.js";
import { RoundService, type SavedRound } from "../../services/roundService.js";

const MIN = 60_000;
const CONFIG: RoundConfig = { sessions: 3, blocks: 3, blockMs: 18 * MIN, breakMs: 3 * MIN, intermissionMs: 12 * MIN };
const SCHEDULE = buildSchedule(CONFIG);
const TOTAL_MS = SCHEDULE.reduce((sum, step) => sum + step.durationMs, 0);

let id = 0;
const req = (extra: object = {}) => ({ requestId: `r${(id += 1)}`, ...extra });
const skipReq = () => req({ word: "SKIP" });

const teamRow = (name: string, netValue: number): TeamRow => ({
  rank: 1, entityId: name.toLowerCase(), name, netValue, cash: netValue, debt: 0, ratio: null, inCall: false, group: null, groupValue: null, captain: false, suspended: false,
});

function setup({ open = true, overrideEnabled = false, timeScale = 1, saved = null as SavedRound | null } = {}) {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  const breaks: boolean[] = [];
  const margin: boolean[] = [];
  const bots: boolean[] = [];
  const announced: string[] = [];
  const events: SavedRound[] = [];
  const changes = { count: 0 };
  const state = { open };
  const captured: number[] = [];
  const restored: number[] = [];
  const forgotten: number[] = [];
  const refusal: { message?: string } = {};
  const table: { teams: TeamRow[] } = { teams: [teamRow("Ant", 100_280)] };
  const round = new RoundService({
    restarts: {
      forgetAfter: (session) => void forgotten.push(session),
      capture: (session) => void captured.push(session),
      restore: (session) => {
        if (refusal.message) throw new FeedRejected(refusal.message);
        restored.push(session);
      },
    },
    config: CONFIG,
    now: () => Date.now(),
    groups: { applyBreak: (on) => void breaks.push(on) },
    bank: { setMarginOn: (on) => void margin.push(on) },
    bots: { setOn: (on) => void bots.push(on) },
    isTradingOpen: () => state.open,
    ledger: { save: async (event) => void events.push(event), load: async () => saved },
    requests: new RequestMemory(),
    announce: (text) => void announced.push(text),
    standings: () => table.teams,
    onChange: () => void (changes.count += 1),
    overrideEnabled,
    timeScale,
  });
  return { round, breaks, margin, bots, announced, events, changes, state, captured, forgotten, restored, refusal, table };
}

/** Real time passing: the interval fires every second, as in production. */
const advance = (ms: number) => vi.advanceTimersByTime(ms);
const timeBeforeIndex = (stepIndex: number) => SCHEDULE.slice(0, stepIndex).reduce((sum, step) => sum + step.durationMs, 0);
const indexOf = (label: string) => SCHEDULE.findIndex((step) => step.label === label);
const indexOfLabel = indexOf;
const timeBefore = (label: string) => timeBeforeIndex(indexOf(label));
function runTo(ctx: ReturnType<typeof setup>, stepIndex: number): void {
  ctx.round.start(req());
  advance(timeBeforeIndex(stepIndex));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("RoundService.assertTradable", () => {
  it("refuses every order until the round starts, and takes them while it runs", () => {
    const { round } = setup();
    expect(() => round.assertTradable()).toThrow(new OrderRejected(ROUND_WAITING_MESSAGE));
    round.start(req());
    expect(() => round.assertTradable()).not.toThrow();
    round.stop();
  });

  it("refuses every order while the round is paused, until it resumes", () => {
    const { round } = setup();
    round.start(req());
    round.pause(req());
    expect(() => round.assertTradable()).toThrow(new OrderRejected(PAUSED_MESSAGE));
    round.resume(req());
    expect(() => round.assertTradable()).not.toThrow();
    round.stop();
  });

  it("after a server restart, refuses every order until the organizer resumes", async () => {
    const saved: SavedRound = { phase: "running", stepIndex: 0, elapsedMs: MIN, overrides: [], interestDue: false };
    const { round } = setup({ saved });
    await round.hydrate();
    expect(() => round.assertTradable()).toThrow(new OrderRejected(PAUSED_MESSAGE));
    round.resume(req());
    expect(() => round.assertTradable()).not.toThrow();
    round.stop();
  });

  it("refuses every order after the closing bell", () => {
    const ctx = setup();
    runTo(ctx, SCHEDULE.length - 1);
    expect(ctx.round.state().phase).toBe("ended");
    expect(() => ctx.round.assertTradable()).toThrow(new OrderRejected(CLOSED_MESSAGE));
  });
});

describe("RoundService start and clock", () => {
  it("starts session 1 block 1 running, switches the bots on once and announces it", () => {
    const { round, bots, breaks, announced, events } = setup();
    expect(round.start(req())).toMatchObject({ done: "The round has started.", fresh: true });
    expect(round.state()).toMatchObject({ phase: "running", stepIndex: 0, session: 1, remainingMs: 18 * MIN, unlocked: [] });
    expect(round.state().step).toMatchObject({ label: "Session 1, block 1", kind: "block" });
    expect(round.state().next?.label).toBe("Session 1, break 1");
    expect(bots).toEqual([true]);
    expect(breaks).toEqual([false]);
    expect(announced).toEqual(["Session 1 has begun."]);
    expect(events.at(-1)).toEqual({ phase: "running", stepIndex: 0, elapsedMs: 0, overrides: [], interestDue: false, result: null });
    round.stop();
  });

  it("refuses to start on a closed market, twice, or after the end, and changes nothing", () => {
    const closed = setup({ open: false });
    expect(() => closed.round.start(req())).toThrow(new FeedRejected("Open the market before starting the round."));
    expect(closed.round.state().phase).toBe("waiting");
    expect(closed.bots).toEqual([]);
    const { round } = setup();
    round.start(req());
    expect(() => round.start(req())).toThrow(new FeedRejected("The round has already started."));
    round.stop();
  });

  it("ends the first block after 18 minutes and starts a break", () => {
    const { round, breaks } = setup();
    round.start(req());
    advance(18 * MIN - 1000);
    expect(round.state().step?.label).toBe("Session 1, block 1");
    advance(1000);
    expect(round.state()).toMatchObject({ stepIndex: 1, remainingMs: 3 * MIN });
    expect(round.state().step?.label).toBe("Session 1, break 1");
    expect(breaks).toEqual([false, true]);
    round.stop();
  });

  it("walks the whole schedule: breaks and intermissions on, blocks off, the bell last", () => {
    const { round, breaks, announced } = setup();
    round.start(req());
    advance(TOTAL_MS);
    expect(breaks).toEqual(SCHEDULE.map((step) => step.kind !== "block"));
    expect(breaks).toHaveLength(18);
    expect(round.state()).toMatchObject({ phase: "ended", step: null, next: null, remainingMs: 0 });
    expect(announced.at(-1)).toBe(CLOSED_MESSAGE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the remaining time exact over a pause of one hour, and resumes the clock", () => {
    const { round, breaks } = setup();
    round.start(req());
    advance(5 * MIN + 12_000);
    const before = round.state().remainingMs;
    expect(round.pause(req())).toMatchObject({ done: "The round is paused." });
    advance(60 * MIN);
    expect(round.state()).toMatchObject({ phase: "paused", stepIndex: 0, remainingMs: before });
    expect(breaks).toEqual([false]);
    round.resume(req());
    expect(round.state().remainingMs).toBe(before);
    advance(before);
    expect(round.state().step?.label).toBe("Session 1, break 1");
    round.stop();
  });

  it("does not drift when ticks arrive late and uneven", () => {
    const { round } = setup();
    round.start(req());
    vi.clearAllTimers();
    // Ticks 700 ms, then 3.1 s, then 0.4 s apart, for an hour.
    const gaps = [700, 3100, 400];
    let elapsed = 0;
    for (let i = 0; elapsed < 60 * MIN; i += 1) {
      vi.setSystemTime(Date.now() + gaps[i % 3]!);
      elapsed += gaps[i % 3]!;
      round.tick();
    }
    const { stepIndex, remainingMs } = round.state();
    const before = timeBeforeIndex(stepIndex);
    expect(before + SCHEDULE[stepIndex]!.durationMs - remainingMs).toBe(elapsed);
  });

  it("scales time only while the override switch is on", () => {
    const off = setup({ timeScale: 60 });
    off.round.start(req());
    advance(18 * 1000);
    expect(off.round.state().stepIndex).toBe(0);
    off.round.stop();
    const on = setup({ timeScale: 60, overrideEnabled: true });
    on.round.start(req());
    advance(18 * 1000);
    expect(on.round.state().stepIndex).toBe(1);
    on.round.stop();
  });

  it("acts once for a repeated request id, answering the first answer", () => {
    const { round, bots, events } = setup();
    const start = req();
    expect(round.start(start).fresh).toBe(true);
    expect(round.start(start)).toMatchObject({ done: "The round has started.", fresh: false });
    expect(bots).toEqual([true]);
    const count = events.length;
    const pause = req();
    round.pause(pause);
    expect(round.pause(pause).fresh).toBe(false);
    expect(events).toHaveLength(count + 1);
    round.stop();
  });
});

describe("RoundService skip, extend and close", () => {
  it("skips one step ahead with a fresh clock and runs that step's effects", () => {
    const { round, breaks } = setup();
    round.start(req());
    advance(4 * MIN);
    expect(round.skip(skipReq())).toMatchObject({ done: "Skipped to Session 1, break 1." });
    expect(round.state()).toMatchObject({ stepIndex: 1, remainingMs: 3 * MIN });
    expect(breaks).toEqual([false, true]);
    round.stop();
  });

  it("skips while paused: stays paused, runs the effects, and resumes with the new step's full time", () => {
    const { round, breaks } = setup();
    round.start(req());
    round.pause(req());
    round.skip(skipReq());
    expect(round.state()).toMatchObject({ phase: "paused", stepIndex: 1, remainingMs: 3 * MIN });
    expect(breaks).toEqual([false, true]);
    round.resume(req());
    advance(3 * MIN);
    expect(round.state().step?.label).toBe("Session 1, block 2");
    round.stop();
  });

  it("rings the bell when the last block is skipped, and skipping again is refused", () => {
    const ctx = setup();
    runTo(ctx, SCHEDULE.length - 2);
    expect(ctx.round.state().step?.label).toBe("Session 3, block 3");
    ctx.round.skip(skipReq());
    expect(ctx.round.state().phase).toBe("ended");
    expect(ctx.breaks.at(-1)).toBe(true);
    expect(ctx.announced.at(-1)).toBe(CLOSED_MESSAGE);
    expect(vi.getTimerCount()).toBe(0);
    expect(() => ctx.round.skip(skipReq())).toThrow(new FeedRejected("The round has ended."));
  });

  it("ends a session early: to its intermission with a fresh clock, running only that step's effects", () => {
    const { round, breaks, announced } = setup();
    round.start(req());
    advance(5 * MIN);
    expect(round.endSession(req({ word: "END" }))).toMatchObject({ done: "Session 1 ended early. Intermission after session 1 has begun.", fresh: true });
    expect(round.state()).toMatchObject({ phase: "running", session: 1, remainingMs: 12 * MIN });
    expect(round.state().step?.label).toBe("Intermission after session 1");
    expect(breaks).toEqual([false, true]);
    // The next session begins as it would have, after the intermission.
    advance(12 * MIN);
    expect(round.state().step?.label).toBe("Session 2, block 1");
    expect(announced.at(-1)).toMatch(/^Session 2 has begun\./);
    round.stop();
  });

  it("ends a paused session early and stays paused; a repeated request id changes nothing", () => {
    const { round, changes } = setup();
    round.start(req());
    round.pause(req());
    const request = req({ word: "END" });
    round.endSession(request);
    const count = changes.count;
    expect(round.state()).toMatchObject({ phase: "paused", stepIndex: indexOfLabel("Intermission after session 1") });
    expect(round.endSession(request)).toMatchObject({ fresh: false });
    expect(changes.count).toBe(count);
    round.stop();
  });

  it("rings the bell when the last session is ended early", () => {
    const ctx = setup();
    runTo(ctx, indexOfLabel("Session 3, block 2"));
    expect(ctx.round.endSession(req({ word: "END" }))).toMatchObject({ done: CLOSED_MESSAGE });
    expect(ctx.round.state().phase).toBe("ended");
    expect(ctx.breaks.at(-1)).toBe(true);
    expect(ctx.announced.at(-1)).toBe(CLOSED_MESSAGE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses without the word, before the start, in an intermission, and after the end", () => {
    const ctx = setup();
    expect(() => ctx.round.endSession(req({ word: "END" }))).toThrow(new FeedRejected("The round has not started."));
    ctx.round.start(req());
    expect(() => ctx.round.endSession(req())).toThrow(new FeedRejected("Type END to confirm."));
    expect(() => ctx.round.endSession(req({ word: "end" }))).toThrow(FeedRejected);
    expect(ctx.round.state().stepIndex).toBe(0);
    ctx.round.endSession(req({ word: "END" }));
    expect(() => ctx.round.endSession(req({ word: "END" }))).toThrow(new FeedRejected("The session has already ended; this is its intermission."));
    ctx.round.close(req({ word: "CLOSE" }));
    expect(() => ctx.round.endSession(req({ word: "END" }))).toThrow(new FeedRejected("The round has ended."));
  });

  it("needs the typed word for skip and close, and a started round", () => {
    const { round, breaks } = setup();
    expect(() => round.skip(skipReq())).toThrow(new FeedRejected("The round has not started."));
    round.start(req());
    expect(() => round.skip(req())).toThrow(new FeedRejected("Type SKIP to confirm."));
    expect(() => round.skip(req({ word: "skip" }))).toThrow(FeedRejected);
    expect(() => round.close(req({ word: "SKIP" }))).toThrow(new FeedRejected("Type CLOSE to confirm."));
    expect(round.state().stepIndex).toBe(0);
    expect(breaks).toEqual([false]);
    round.stop();
  });

  it("extends the step, never beyond the cap, and refuses bad minutes and the closing bell", () => {
    const { round } = setup();
    round.start(req());
    expect(round.extend(req({ minutes: 5 })).done).toBe("The step is 5 minutes longer.");
    expect(round.state().remainingMs).toBe(23 * MIN);
    expect(round.extend(req({ minutes: 30 })).done).toBe("The step is 10 minutes longer.");
    expect(round.state().remainingMs).toBe(33 * MIN);
    expect(() => round.extend(req({ minutes: 1 }))).toThrow(FeedRejected);
    expect(() => round.extend(req({ minutes: -2 }))).toThrow(new FeedRejected("Say how many minutes to add."));
    expect(() => round.extend(req({ minutes: "5" }))).toThrow(FeedRejected);
    round.stop();
  });

  it("rings the closing bell on CLOSE: ended, break on, announced, timer stopped", () => {
    const { round, breaks, announced } = setup();
    round.start(req());
    expect(round.close(req({ word: "CLOSE" })).done).toBe(CLOSED_MESSAGE);
    expect(round.state().phase).toBe("ended");
    expect(breaks).toEqual([false, true]);
    expect(announced.at(-1)).toBe(CLOSED_MESSAGE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses pause and resume in the wrong phase", () => {
    const { round } = setup();
    expect(() => round.pause(req())).toThrow(new FeedRejected("The round is not running."));
    expect(() => round.resume(req())).toThrow(new FeedRejected("The round is not running."));
    round.start(req());
    expect(() => round.resume(req())).toThrow(new FeedRejected("The round is already running."));
    round.pause(req());
    expect(() => round.pause(req())).toThrow(new FeedRejected("The round is already paused."));
    round.stop();
  });
});

describe("RoundService sessions, margin and interest", () => {
  it("turns margin on at the first step of session 3 only, and announces what each session opens", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 3, block 1") - 1);
    expect(ctx.margin).toEqual([]);
    expect(ctx.announced).toEqual([
      "Session 1 has begun.",
      "Session 2 has begun. Now open: rumours, dividends.",
    ]);
    advance(12 * MIN);
    expect(ctx.margin).toEqual([true]);
    expect(ctx.announced.at(-1)).toBe("Session 3 has begun. Now open: loans, short selling, mergers.");
    expect(ctx.round.state().unlocked).toEqual(["rumours", "dividends", "loans", "shorting", "mergers"]);
    ctx.round.stop();
  });

  it("raises interestDue at a session 3 break, never at other breaks, and never charges", () => {
    const ctx = setup();
    ctx.round.start(req());
    const skipTo = (label: string) => {
      while (ctx.round.state().stepIndex < indexOf(label)) ctx.round.skip(skipReq());
    };
    skipTo("Session 2, break 2");
    expect(ctx.round.state().interestDue).toBe(false);
    expect(ctx.announced.some((text) => text.startsWith("Interest"))).toBe(false);
    skipTo("Session 3, break 1");
    expect(ctx.round.state().interestDue).toBe(true);
    // Asked of the organizer by the console alone; the feed is read by every student.
    expect(ctx.announced.some((text) => text.startsWith("Interest"))).toBe(false);
    expect(ctx.events.at(-1)?.interestDue).toBe(true);
    ctx.round.skip(skipReq());
    expect(ctx.round.state().interestDue).toBe(false);
    ctx.round.stop();
  });

  it("drops the interest prompt when the closing bell rings", () => {
    const ctx = setup();
    ctx.round.start(req());
    while (ctx.round.state().stepIndex < indexOf("Session 3, break 1")) ctx.round.skip(skipReq());
    expect(ctx.round.state().interestDue).toBe(true);
    ctx.round.close(req({ word: "CLOSE" }));
    expect(ctx.round.state().interestDue).toBe(false);
    expect(ctx.events.at(-1)?.interestDue).toBe(false);
  });
});

describe("RoundService gates", () => {
  const check = (round: RoundService, feature: FeatureKey) => round.gates.check(feature);

  it("lets everything through before the round starts and after it ends", () => {
    const { round } = setup();
    for (const feature of ["rumours", "dividends", "loans", "shorting", "mergers"] as const) check(round, feature);
    round.start(req());
    expect(() => check(round, "loans")).toThrow(new OrderRejected(lockedMessage("loans", 3)));
    round.close(req({ word: "CLOSE" }));
    check(round, "loans");
  });

  it("locks by session, also while paused, and opens at the unlock step", () => {
    const ctx = setup();
    ctx.round.start(req());
    expect(() => check(ctx.round, "rumours")).toThrow(new OrderRejected(lockedMessage("rumours", 2)));
    ctx.round.pause(req());
    expect(() => check(ctx.round, "rumours")).toThrow(OrderRejected);
    ctx.round.resume(req());
    advance(timeBefore("Session 2, block 1") - 1000);
    expect(() => check(ctx.round, "rumours")).toThrow(OrderRejected);
    advance(1000);
    check(ctx.round, "rumours");
    check(ctx.round, "dividends");
    expect(() => check(ctx.round, "shorting")).toThrow(new OrderRejected(lockedMessage("shorting", 3)));
    ctx.round.stop();
  });

  it("refuses an override on a server without the switch and changes nothing", () => {
    const { round, events } = setup();
    round.start(req());
    const count = events.length;
    expect(() => round.override(req({ feature: "loans", on: true, word: "OVERRIDE" }))).toThrow(
      new FeedRejected("Round override is switched off on this server."),
    );
    expect(() => check(round, "loans")).toThrow(OrderRejected);
    expect(events).toHaveLength(count);
    expect(round.state().overrideAllowed).toBe(false);
    round.stop();
  });

  it("with the switch and the word, opens one feature until the next session starts", () => {
    const ctx = setup({ overrideEnabled: true });
    ctx.round.start(req());
    expect(() => ctx.round.override(req({ feature: "loans", on: true, word: "no" }))).toThrow(new FeedRejected("Type OVERRIDE to confirm."));
    expect(() => ctx.round.override(req({ feature: "bonds", on: true, word: "OVERRIDE" }))).toThrow(FeedRejected);
    ctx.round.override(req({ feature: "loans", on: true, word: "OVERRIDE" }));
    check(ctx.round, "loans");
    expect(() => check(ctx.round, "shorting")).toThrow(OrderRejected);
    expect(ctx.round.state().unlocked).toEqual(["loans"]);
    ctx.round.override(req({ feature: "loans", on: false, word: "OVERRIDE" }));
    expect(() => check(ctx.round, "loans")).toThrow(OrderRejected);
    ctx.round.override(req({ feature: "loans", on: true, word: "OVERRIDE" }));
    advance(timeBefore("Session 2, block 1"));
    expect(() => check(ctx.round, "loans")).toThrow(OrderRejected);
    ctx.round.stop();
  });

  it("refuses an override before the round starts", () => {
    const { round } = setup({ overrideEnabled: true });
    expect(() => round.override(req({ feature: "loans", on: true, word: "OVERRIDE" }))).toThrow(new FeedRejected("The round has not started."));
  });
});

describe("RoundService saved state and restart", () => {
  const lastSaved = (events: SavedRound[]) => events.at(-1)!;

  it("saves the elapsed time of a running step at least every 10 seconds", () => {
    const { round, events } = setup();
    round.start(req());
    advance(5 * MIN + 3000);
    const saved = lastSaved(events);
    expect(saved.phase).toBe("running");
    expect(5 * MIN + 3000 - saved.elapsedMs).toBeLessThanOrEqual(10_000);
    expect(events.length).toBeLessThan(40);
    round.stop();
  });

  it("restores a running round paused, with the same step and elapsed time", async () => {
    const first = setup();
    first.round.start(req());
    advance(7 * MIN);
    first.round.stop();
    const saved = lastSaved(first.events);
    const second = setup({ saved });
    await second.round.hydrate();
    expect(second.round.state()).toMatchObject({ phase: "paused", stepIndex: 0, remainingMs: 18 * MIN - saved.elapsedMs });
    expect(lastSaved(second.events)).toMatchObject({ phase: "paused", elapsedMs: saved.elapsedMs });
    expect(second.breaks).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    advance(60 * MIN);
    expect(second.round.state().stepIndex).toBe(0);
  });

  it("pause, restart, resume: the remaining time is exact and no break is doubled or skipped", async () => {
    const first = setup();
    runTo(first, indexOf("Session 1, break 1"));
    advance(MIN);
    first.round.pause(req());
    const second = setup({ saved: lastSaved(first.events) });
    await second.round.hydrate();
    expect(second.round.state()).toMatchObject({ phase: "paused", remainingMs: 2 * MIN });
    second.round.resume(req());
    // The break was restored with the saved switch; resuming puts it in line with the step, once.
    expect(second.breaks).toEqual([true]);
    advance(2 * MIN);
    expect(second.round.state().step?.label).toBe("Session 1, block 2");
    expect(second.breaks).toEqual([true, false]);
    second.round.stop();
  });

  it("restores the overrides, the interest prompt and the margin switch in session 3", async () => {
    const saved: SavedRound = { phase: "running", stepIndex: indexOf("Session 3, break 2"), elapsedMs: 1000, overrides: ["mergers"], interestDue: true };
    const { round, margin } = setup({ saved });
    await round.hydrate();
    expect(round.state()).toMatchObject({ phase: "paused", interestDue: true, session: 3 });
    expect(margin).toEqual([true]);
    const early = setup({ saved: { ...saved, stepIndex: 0, overrides: [], interestDue: false } });
    await early.round.hydrate();
    expect(early.margin).toEqual([]);
  });

  it("keeps an ended round ended, and waiting when nothing is saved", async () => {
    const ended = setup({ saved: { phase: "ended", stepIndex: SCHEDULE.length - 1, elapsedMs: 0, overrides: [], interestDue: false } });
    await ended.round.hydrate();
    expect(ended.round.state().phase).toBe("ended");
    expect(ended.events).toEqual([]);
    const fresh = setup();
    await fresh.round.hydrate();
    expect(fresh.round.state().phase).toBe("waiting");
  });

  it("restores a negative elapsed time (an extended step) as it was saved", async () => {
    const { round } = setup({ saved: { phase: "paused", stepIndex: 0, elapsedMs: -5 * MIN, overrides: [], interestDue: false } });
    await round.hydrate();
    expect(round.state().remainingMs).toBe(23 * MIN);
  });
});

describe("RoundService closing bell and the real break switch", () => {
  function groupsWith(closed: () => boolean, open = true) {
    const pushed: unknown[] = [];
    const groups = new GroupService({
      feed: { announce: vi.fn(() => ({ id: "i", type: "market", headline: "", postedAt: 0 })) },
      writes: { push: (entry: unknown) => void pushed.push(entry) },
      requests: new RequestMemory(),
      isTradingOpen: () => open,
      isClosed: closed,
    } as unknown as ConstructorParameters<typeof GroupService>[0]);
    return { groups, pushed };
  }

  it("after the bell, ending the break is refused with CLOSED_MESSAGE and the market stays on break", () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const held: { round?: RoundService } = {};
    const { groups, pushed } = groupsWith(() => held.round?.state().phase === "ended");
    const round = (held.round = new RoundService({
      config: CONFIG, now: () => Date.now(), groups, bank: { setMarginOn: () => undefined }, bots: { setOn: () => undefined },
      restarts: { capture: () => undefined, restore: () => undefined, forgetAfter: () => undefined },
      isTradingOpen: () => true, ledger: { save: async () => undefined, load: async () => null }, requests: new RequestMemory(),
      announce: () => undefined, standings: () => [], onChange: () => undefined, overrideEnabled: false, timeScale: 1,
    }));
    round.start(req());
    expect(groups.onBreak).toBe(false);
    // Before the bell, with a round running, the organizer's break works as before.
    groups.setBreak({ requestId: "b1", on: true });
    groups.setBreak({ requestId: "b2", on: false });
    advance(TOTAL_MS);
    expect(round.state().phase).toBe("ended");
    expect(groups.onBreak).toBe(true);
    const saved = pushed.length;
    expect(() => groups.setBreak({ requestId: "b3", on: false })).toThrow(new FeedRejected(CLOSED_MESSAGE));
    expect(() => groups.applyBreak(false)).toThrow(new FeedRejected(CLOSED_MESSAGE));
    expect(groups.onBreak).toBe(true);
    expect(pushed).toHaveLength(saved);
    // Starting a break is still allowed (a no-op here: already on).
    groups.applyBreak(true);
  });

  it("after the bell, inviting and accepting are refused although the market is on a break", async () => {
    const { groups } = groupsWith(() => true);
    groups.restoreBreak({ on: true });
    await expect(groups.invite("a", "Bravo")).rejects.toThrow(new OrderRejected(CLOSED_MESSAGE));
    expect(() => groups.respond("a", "invite-id", true)).toThrow(new OrderRejected(CLOSED_MESSAGE));
  });

  it("with no round the closing guard is not in play", () => {
    const { groups } = groupsWith(() => false);
    groups.setBreak({ requestId: "a", on: true });
    groups.setBreak({ requestId: "b", on: false });
    expect(groups.onBreak).toBe(false);
  });

  it("applyBreak saves the same break event as setBreak, once, without a request id", () => {
    const { groups, pushed } = groupsWith(() => false);
    groups.applyBreak(true);
    groups.applyBreak(true);
    groups.applyBreak(false);
    expect(pushed).toMatchObject([
      { feed: { item: { type: "break", details: { on: true } } } },
      { feed: { item: { type: "break", details: { on: false } } } },
    ]);
    expect(pushed[0]).not.toHaveProperty("feed.answer");
  });

  it("says that loans opened early also need margin trading on", () => {
    const { round } = setup({ overrideEnabled: true });
    round.start(req());
    const result = round.override(req({ feature: "loans", on: true, word: "OVERRIDE" }));
    expect(result).toMatchObject({ done: "Override: loans opened. Margin trading must also be on." });
    round.stop();
  });
});

const backReq = () => req({ word: "BACK" });

describe("RoundService final standings", () => {
  it("has none until the bell, then keeps the standings of that moment whatever changes later", () => {
    const ctx = setup();
    ctx.round.start(req());
    expect(ctx.round.result).toBeNull();
    advance(TOTAL_MS);
    const rang = Date.now();
    expect(ctx.round.result).toEqual({ at: rang, teams: [teamRow("Ant", 100_280)] });

    // A split or a dividend after the bell moves money, never the result.
    ctx.table.teams = [teamRow("Bee", 1)];
    advance(MIN);
    expect(ctx.round.result).toEqual({ at: rang, teams: [teamRow("Ant", 100_280)] });
  });

  it.each([
    ["the bell is rung early", (ctx: ReturnType<typeof setup>) => ctx.round.close(req({ word: "CLOSE" }))],
    ["the last session is ended early", (ctx: ReturnType<typeof setup>) => ctx.round.endSession(req({ word: "END" }))],
    ["the last block is skipped", (ctx: ReturnType<typeof setup>) => ctx.round.skip(skipReq())],
  ])("takes them when %s", (_when, ring) => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 3, block 3"));
    ring(ctx);
    expect(ctx.round.state().phase).toBe("ended");
    expect(ctx.round.result?.teams).toEqual([teamRow("Ant", 100_280)]);
  });

  it("reads the prices of a closed market, so the longer final average applies", () => {
    const phases: string[] = [];
    const ctx = setup();
    Object.defineProperty(ctx.table, "teams", { get: () => (phases.push(ctx.round.state().phase), []) });
    ctx.round.start(req());
    ctx.round.close(req({ word: "CLOSE" }));
    expect(phases).toEqual(["ended"]);
  });

  it("saves them with the bell itself, and has the same ones after a server restart", async () => {
    const ctx = setup();
    ctx.round.start(req());
    ctx.round.close(req({ word: "CLOSE" }));
    const saved = ctx.events.at(-1)!;
    expect(saved).toMatchObject({ phase: "ended", result: ctx.round.result });

    const again = setup({ saved: structuredClone(saved) });
    again.table.teams = [];
    await again.round.hydrate();
    expect(again.round.result).toEqual(saved.result);
  });

  it("drops them when the organizer goes back, and takes them afresh at the next bell", () => {
    const ctx = setup();
    ctx.round.start(req());
    ctx.round.close(req({ word: "CLOSE" }));
    ctx.round.back(backReq());
    expect(ctx.round.result).toBeNull();
    expect(ctx.events.at(-1)!.result).toBeNull();

    ctx.table.teams = [teamRow("Bee", 200_000)];
    ctx.round.resume(req());
    ctx.round.close(req({ word: "CLOSE" }));
    expect(ctx.round.result?.teams).toEqual([teamRow("Bee", 200_000)]);
  });
});
const restartReq = (session: number) => req({ word: "RESTART", session });

describe("RoundService going back", () => {
  it("returns one step with a full clock and moves no money", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 1, break 1"));
    expect(ctx.round.back(backReq()).done).toBe("Back to Session 1, block 1.");
    expect(ctx.round.state()).toMatchObject({ phase: "running", stepIndex: 0, remainingMs: 18 * MIN });
    expect(ctx.breaks.at(-1)).toBe(false);
    expect(ctx.restored).toEqual([]);
    expect(() => ctx.round.back(backReq())).toThrow(new FeedRejected("This is the first step."));
    ctx.round.stop();
  });

  it("undoes a bell rung early by returning to the step it cut short, paused and still on break", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 1, block 2"));
    ctx.round.close(req({ word: "CLOSE" }));
    ctx.round.back(backReq());
    expect(ctx.round.state()).toMatchObject({ phase: "paused", stepIndex: indexOf("Session 1, block 2"), session: 1 });
    expect(ctx.breaks.at(-1)).toBe(true);
    ctx.round.resume(req());
    expect(ctx.breaks.at(-1)).toBe(false);
    ctx.round.stop();
  });

  it("returns from a bell that rang on time to the last block", () => {
    const ctx = setup();
    ctx.round.start(req());
    advance(TOTAL_MS);
    ctx.round.back(backReq());
    expect(ctx.round.state()).toMatchObject({ phase: "paused", stepIndex: indexOf("Session 3, block 3") });
  });

  it("forgets later sessions' starting points only once trading is back in an earlier one", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 2, block 1"));
    ctx.round.back(backReq());
    expect(ctx.forgotten).toEqual([]);
    ctx.round.back(backReq());
    expect(ctx.forgotten).toEqual([1]);
    ctx.round.stop();
  });

  it("needs a started round and the typed word", () => {
    const { round } = setup();
    expect(() => round.back(backReq())).toThrow(new FeedRejected("The round has not started."));
    round.start(req());
    expect(() => round.back(req({ word: "SKIP" }))).toThrow(new FeedRejected("Type BACK to confirm."));
    round.stop();
  });
});

describe("RoundService restarting", () => {
  it("notes the opening state at the start and each session as it begins", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 2, block 1"));
    expect(ctx.captured).toEqual([0, 1, 2]);
    ctx.round.stop();
  });

  it("puts a session back to its first step, paused, on break, with its money restored", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 2, block 2"));
    expect(ctx.round.restart(restartReq(1)).done).toBe("Session 1 is restarted and paused. Resume when ready.");
    expect(ctx.restored).toEqual([1]);
    expect(ctx.round.state()).toMatchObject({ phase: "paused", stepIndex: 0, remainingMs: 18 * MIN, session: 1 });
    expect([ctx.breaks.at(-1), ctx.margin.at(-1)]).toEqual([true, false]);
    expect(ctx.announced.at(-1)).toBe("Session 1 has been restarted. Money and shares are back to where they stood when it began.");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("puts the whole event back to before the start, with the bots off", () => {
    const ctx = setup();
    runTo(ctx, indexOf("Session 2, block 1"));
    ctx.round.restart(restartReq(0));
    expect(ctx.restored).toEqual([0]);
    expect(ctx.round.state()).toMatchObject({ phase: "waiting", session: null });
    expect(ctx.bots.at(-1)).toBe(false);
    ctx.round.start(req());
    expect(ctx.round.state()).toMatchObject({ phase: "running", stepIndex: 0 });
    expect(ctx.breaks.at(-1)).toBe(false);
    ctx.round.stop();
  });

  it("refuses a later session, a missing word or an impossible restore, and changes nothing", () => {
    const ctx = setup();
    expect(() => ctx.round.restart(restartReq(1))).toThrow(new FeedRejected("The round has not started."));
    runTo(ctx, indexOf("Session 1, block 2"));
    expect(() => ctx.round.restart(restartReq(2))).toThrow(new FeedRejected("Session 2 has not started yet."));
    expect(() => ctx.round.restart(req({ word: "SKIP", session: 1 }))).toThrow(new FeedRejected("Type RESTART to confirm."));
    expect(() => ctx.round.restart(restartReq(7))).toThrow(new FeedRejected("Say which session to restart, or the whole event."));
    ctx.refusal.message = "Reinstate Bravo first: it was in a group then.";
    expect(() => ctx.round.restart(restartReq(1))).toThrow(new FeedRejected("Reinstate Bravo first: it was in a group then."));
    expect(ctx.round.state()).toMatchObject({ phase: "running", stepIndex: indexOf("Session 1, block 2") });
    ctx.round.stop();
  });
});

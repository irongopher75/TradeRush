import { describe, expect, it } from "vitest";
import { ROUND_EXTEND_MAX_MS } from "@trade-rush/shared";
import { buildSchedule, endSession, extend, pause, remaining, resume, skip, start, tick, waiting, type Machine, type RoundConfig } from "./roundStateMachine.js";

const MIN = 60_000;
const config: RoundConfig = { sessions: 3, blocks: 3, blockMs: 18 * MIN, breakMs: 3 * MIN, intermissionMs: 12 * MIN };
const schedule = buildSchedule(config);
const running = (stepIndex = 0, elapsedMs = 0): Machine => ({ phase: "running", stepIndex, elapsedMs });

describe("buildSchedule", () => {
  it("has 3 x (3 blocks + 2 breaks), 2 intermissions and a closing step", () => {
    const count = (kind: string) => schedule.filter((s) => s.kind === kind).length;
    expect(count("block")).toBe(9);
    expect(count("break")).toBe(6);
    expect(count("intermission")).toBe(2);
    expect(count("closing")).toBe(1);
    expect(schedule).toHaveLength(18);
  });
  it("lasts 204 minutes with the defaults", () => {
    expect(schedule.reduce((sum, s) => sum + s.durationMs, 0)).toBe(204 * MIN);
  });
  it("orders and labels the steps", () => {
    expect(schedule.slice(0, 6).map((s) => s.label)).toEqual([
      "Session 1, block 1",
      "Session 1, break 1",
      "Session 1, block 2",
      "Session 1, break 2",
      "Session 1, block 3",
      "Intermission after session 1",
    ]);
    expect(schedule[6]).toMatchObject({ kind: "block", session: 2, block: 1 });
    expect(schedule.at(-2)).toMatchObject({ kind: "block", session: 3, block: 3 });
    expect(schedule.at(-1)).toEqual({ kind: "closing", session: 3, label: "Closing bell", durationMs: 0 });
    expect(schedule.filter((s) => s.kind === "intermission").map((s) => s.session)).toEqual([1, 2]);
  });
  it("carries a theme but never puts it in a label", () => {
    const themed = buildSchedule({ ...config, themes: ["Alpha", undefined, "Gamma"] });
    expect(themed[0]).toMatchObject({ theme: "Alpha" });
    expect(themed.find((s) => s.session === 2)).not.toHaveProperty("theme", expect.anything());
    expect(themed.some((s) => /Alpha|Gamma/.test(s.label))).toBe(false);
  });
});

describe("start, pause, resume", () => {
  it("start moves waiting to running at step 0 and does nothing otherwise", () => {
    expect(start(waiting())).toEqual({ phase: "running", stepIndex: 0, elapsedMs: 0 });
    const p: Machine = { phase: "paused", stepIndex: 3, elapsedMs: 5 };
    expect(start(p)).toEqual(p);
  });
  it("pause freezes elapsed: ticks do nothing while paused", () => {
    const p = pause(running(0, 1000));
    expect(p.phase).toBe("paused");
    const after = tick(p, schedule, 10 * MIN);
    expect(after.machine).toEqual(p);
    expect(after.began).toEqual([]);
  });
  it("resume continues from the same elapsed time", () => {
    const m = tick(resume(pause(running(0, 1000))), schedule, 500);
    expect(m.machine).toEqual(running(0, 1500));
  });
  it("pause and resume ignore the wrong phase", () => {
    expect(pause(waiting())).toEqual(waiting());
    expect(resume(running())).toEqual(running());
  });
});

describe("tick", () => {
  it("stays inside a step and lists nothing began", () => {
    expect(tick(running(0, 0), schedule, 17 * MIN)).toEqual({ machine: running(0, 17 * MIN), began: [] });
  });
  it("lists the step that began when a boundary is crossed, keeping the overshoot", () => {
    const r = tick(running(0, 17 * MIN), schedule, 2 * MIN);
    expect(r.machine).toEqual(running(1, MIN));
    expect(r.began).toEqual([schedule[1]]);
  });
  it("lists every step crossed by a large delta, in order", () => {
    const r = tick(running(0, 0), schedule, (18 + 3 + 18) * MIN + 5);
    expect(r.began.map((s) => s.label)).toEqual(["Session 1, break 1", "Session 1, block 2", "Session 1, break 2"]);
    expect(r.machine).toEqual(running(3, 5));
  });
  it("ends the round after the closing bell, listing it", () => {
    const last = schedule.length - 2;
    const r = tick(running(last, 0), schedule, 18 * MIN);
    expect(r.began.map((s) => s.kind)).toEqual(["closing"]);
    expect(r.machine).toEqual({ phase: "ended", stepIndex: schedule.length - 1, elapsedMs: 0 });
    expect(tick(r.machine, schedule, MIN).began).toEqual([]);
  });
});

describe("skip", () => {
  it("moves to the next step with a fresh clock, keeping the phase", () => {
    expect(skip(running(0, 5 * MIN), schedule)).toEqual(running(1, 0));
    expect(skip({ phase: "paused", stepIndex: 0, elapsedMs: 5 }, schedule)).toEqual({ phase: "paused", stepIndex: 1, elapsedMs: 0 });
  });
  it("on the last block lands on closing, then ended", () => {
    const closing = skip(running(schedule.length - 2, MIN), schedule);
    expect(closing).toEqual(running(schedule.length - 1, 0));
    expect(skip(closing, schedule)).toEqual({ phase: "ended", stepIndex: schedule.length - 1, elapsedMs: 0 });
  });
  it("does nothing before the start or after the end", () => {
    expect(skip(waiting(), schedule)).toEqual(waiting());
    const ended: Machine = { phase: "ended", stepIndex: schedule.length - 1, elapsedMs: 0 };
    expect(skip(ended, schedule)).toEqual(ended);
  });
});

describe("extend and remaining", () => {
  it("remaining is the step length less elapsed, and 0 once ended or waiting", () => {
    expect(remaining(running(0, 5 * MIN), schedule)).toBe(13 * MIN);
    expect(remaining({ phase: "ended", stepIndex: schedule.length - 1, elapsedMs: 0 }, schedule)).toBe(0);
    expect(remaining(waiting(), schedule)).toBe(0);
  });
  it("extend adds time to the current step", () => {
    const m = extend(running(0, 5 * MIN), 2 * MIN);
    expect(remaining(m, schedule)).toBe(15 * MIN);
  });
  it("extend works while paused", () => {
    const m = extend({ phase: "paused", stepIndex: 0, elapsedMs: 0 }, MIN);
    expect(remaining(m, schedule)).toBe(19 * MIN);
  });
  it("extend beyond the cap is clamped", () => {
    const m = extend(extend(running(0, 0), 10 * MIN), 10 * MIN);
    expect(remaining(m, schedule)).toBe(18 * MIN + ROUND_EXTEND_MAX_MS);
  });
  it("extend ignores zero, negative and non-running-or-paused", () => {
    expect(extend(running(0, 0), 0)).toEqual(running(0, 0));
    expect(extend(running(0, 0), -MIN)).toEqual(running(0, 0));
    expect(extend(waiting(), MIN)).toEqual(waiting());
  });
});

describe("endSession", () => {
  const indexOf = (label: string) => schedule.findIndex((step) => step.label === label);

  it("jumps from any step of a session to its intermission with a fresh clock", () => {
    for (const label of ["Session 1, block 1", "Session 1, break 2", "Session 1, block 3"]) {
      expect(endSession(running(indexOf(label), 5 * MIN), schedule)).toEqual(running(indexOf("Intermission after session 1"), 0));
    }
    expect(endSession(running(indexOf("Session 2, block 2"), 2 * MIN), schedule).stepIndex).toBe(indexOf("Intermission after session 2"));
  });

  it("jumps from the last session to the closing bell, and keeps a paused clock paused", () => {
    const paused: Machine = { phase: "paused", stepIndex: indexOf("Session 3, break 1"), elapsedMs: MIN };
    expect(endSession(paused, schedule)).toEqual({ phase: "paused", stepIndex: schedule.length - 1, elapsedMs: 0 });
  });

  it("changes nothing in an intermission, at the bell, while waiting, or once ended", () => {
    const states: Machine[] = [
      running(indexOf("Intermission after session 1"), MIN),
      running(schedule.length - 1, 0),
      waiting(),
      { phase: "ended", stepIndex: schedule.length - 1, elapsedMs: 0 },
    ];
    for (const m of states) expect(endSession(m, schedule)).toBe(m);
  });
});

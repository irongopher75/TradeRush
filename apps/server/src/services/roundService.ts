import {
  BACK_WORD,
  CLOSE_WORD,
  CLOSED_MESSAGE,
  END_SESSION_WORD,
  OVERRIDE_WORD,
  RESTART_WORD,
  ROUND_EXTEND_MAX_MS,
  SKIP_WORD,
  lockedMessage,
  roundRefusal,
  type FeatureKey,
  type FinalStandings,
  type RoundState,
  type RoundStep,
  type TeamRow,
} from "@trade-rush/shared";
import { ROUND_SAVE_MS, ROUND_TICK_MS } from "../config/constants.js";
import { OrderRejected } from "../domain/engine/rejection.js";
import { FeedRejected, isRecord } from "../domain/market/news.js";
import { featuresFor, interestDueAt, isUnlocked, unlockSession } from "../domain/rounds/features.js";
import * as clock from "../domain/rounds/roundStateMachine.js";
import type { RoundConfig } from "../domain/rounds/roundStateMachine.js";
import type { RequestMemory } from "./requestMemory.js";

/** What one `round` ledger event holds; the latest one is the round at boot. */
export interface SavedRound {
  phase: clock.Machine["phase"];
  stepIndex: number;
  elapsedMs: number;
  overrides: FeatureKey[];
  interestDue: boolean;
  /** With the bell's own save, so the round is never saved as over without them. */
  result?: FinalStandings | null;
}

/** What the guarding services ask before a gated action. */
export interface RoundGates {
  /** Throws OrderRejected(lockedMessage) when the round is running or paused and the feature is still locked. */
  check(feature: FeatureKey): void;
}

type Result = { done: string; fresh: boolean };

/** Features by name, as the announcements say them. */
const FEATURE_NAMES: Record<FeatureKey, string> = {
  rumours: "rumours",
  dividends: "dividends",
  loans: "loans",
  shorting: "short selling",
  mergers: "mergers",
};

const NOT_RUNNING = "The round is not running.";

/**
 * The event clock. One timer; each tick takes the time from `now()` and moves on by the time since the
 * previous tick, so the sum of the deltas is always `now - start` and error never builds up. Each step
 * that begins switches the market break, the margin switch and the announcements; every change is
 * saved as a `round` event and the elapsed time of a running step at least every ROUND_SAVE_MS.
 *
 * A round restored at boot is always paused, with the elapsed time kept: the organizer resumes it, so
 * time the server was down is never counted. Circuit breakers and the bots are never touched by the
 * clock, apart from the one switch-on at the start. Before `start` and after the closing bell the
 * gates let everything through; after the bell the market is a break that never ends.
 */
export class RoundService {
  private schedule: RoundStep[];
  private machine = clock.waiting();
  private overrides = new Set<FeatureKey>();
  private interestDue = false;
  private final: FinalStandings | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** When the machine's elapsed time was last brought up to date, and when it was last saved. */
  private syncedAt = 0;
  private savedAt = 0;
  private readonly scale: number;

  readonly gates: RoundGates = {
    check: (feature) => {
      const { phase } = this.machine;
      if (phase !== "running" && phase !== "paused") return;
      if (!isUnlocked(feature, this.session(), this.overrides)) throw new OrderRejected(lockedMessage(feature, unlockSession(feature)));
    },
  };

  constructor(
    private deps: {
      config: RoundConfig;
      now: () => number;
      groups: { applyBreak(on: boolean): void };
      /** Where a restart can return to; `restore` throws FeedRejected and changes nothing. */
      restarts: { capture(session: number): void; restore(session: number): void; forgetAfter(session: number): void };
      bank: { setMarginOn(on: boolean): void };
      bots: { setOn(on: boolean): void };
      isTradingOpen(): boolean;
      ledger: { save(event: SavedRound): Promise<void>; load(): Promise<SavedRound | null> };
      requests: RequestMemory;
      announce(text: string): void;
      /** Every team as it stands now. */
      standings(): TeamRow[];
      onChange(): void;
      overrideEnabled: boolean;
      /** Schedule time per real time; honoured only while `overrideEnabled`. */
      timeScale: number;
    },
  ) {
    this.schedule = clock.buildSchedule(deps.config);
    this.scale = deps.overrideEnabled && deps.timeScale > 1 ? deps.timeScale : 1;
  }

  /** At boot: the latest saved round, paused if it was running. Nothing saved means waiting. */
  async hydrate(): Promise<void> {
    const saved = await this.deps.ledger.load();
    if (!saved) return;
    const wasRunning = saved.phase === "running";
    this.machine = { phase: wasRunning ? "paused" : saved.phase, stepIndex: saved.stepIndex, elapsedMs: saved.elapsedMs };
    this.overrides = new Set(saved.overrides);
    this.interestDue = saved.interestDue;
    this.final = saved.result ?? null;
    // The margin switch is memory only, so a restart in session 3 would leave shorting open with margin off.
    if (this.session() === 3 && this.machine.phase !== "ended") this.deps.bank.setMarginOn(true);
    if (wasRunning) this.persist();
    this.deps.onChange();
  }

  /**
   * Throws OrderRejected unless the round is running. A round restored at boot is paused, so after a
   * server restart nothing trades until the organizer resumes it.
   */
  assertTradable(): void {
    const refusal = roundRefusal(this.machine.phase);
    if (refusal) throw new OrderRejected(refusal);
  }

  /** Clears the timer. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The standings taken at the closing bell, whatever has moved since; none before it, or once the organizer goes back. */
  get result(): FinalStandings | null {
    return this.final;
  }

  state(): RoundState {
    const { phase, stepIndex } = this.machine;
    const idle = phase === "waiting" || phase === "ended";
    const now = this.deps.now();
    const running = phase === "running";
    const remainingMs = clock.remaining(
      running ? { ...this.machine, elapsedMs: this.machine.elapsedMs + (now - this.syncedAt) * this.scale } : this.machine,
      this.schedule,
    );
    const step = idle ? null : { ...this.schedule[stepIndex]!, ...(running ? { endsAtMs: now + remainingMs / this.scale } : {}) };
    const session = this.session();
    return {
      phase,
      stepIndex,
      step,
      next: (phase === "waiting" ? this.schedule[0] : idle ? undefined : this.schedule[stepIndex + 1]) ?? null,
      remainingMs,
      session,
      unlocked: [...new Set([...featuresFor(session), ...this.overrides])],
      interestDue: this.interestDue,
      overrideAllowed: this.deps.overrideEnabled,
    };
  }

  /** Needs an open market and a round not yet started. */
  start(payload: unknown): Result {
    return this.deps.requests.once("round:start", payload, () => {
      if (this.machine.phase === "ended") throw new FeedRejected("The round has ended.");
      if (this.machine.phase !== "waiting") throw new FeedRejected("The round has already started.");
      if (!this.deps.isTradingOpen()) throw new FeedRejected("Open the market before starting the round.");
      this.machine = clock.start(this.machine);
      this.syncedAt = this.deps.now();
      // Kept from the market's opening; this is for a market opened by a server without it.
      this.deps.restarts.capture(0);
      // Once: the organizer may switch them off by hand afterwards.
      this.deps.bots.setOn(true);
      this.enter(this.schedule[0]!);
      this.startTimer();
      this.changed();
      return { done: "The round has started." };
    });
  }

  pause(payload: unknown): Result {
    return this.deps.requests.once("round:pause", payload, () => {
      this.tick();
      if (this.machine.phase === "paused") throw new FeedRejected("The round is already paused.");
      if (this.machine.phase !== "running") throw new FeedRejected(NOT_RUNNING);
      this.machine = clock.pause(this.machine);
      this.stop();
      this.changed();
      return { done: "The round is paused." };
    });
  }

  resume(payload: unknown): Result {
    return this.deps.requests.once("round:resume", payload, () => {
      if (this.machine.phase === "running") throw new FeedRejected("The round is already running.");
      if (this.machine.phase !== "paused") throw new FeedRejected(NOT_RUNNING);
      this.machine = clock.resume(this.machine);
      this.syncedAt = this.deps.now();
      // A skip made while paused, or a break switched by hand, is brought back in line with the step.
      this.deps.groups.applyBreak(this.schedule[this.machine.stepIndex]!.kind !== "block");
      this.startTimer();
      this.changed();
      return { done: "The round has resumed." };
    });
  }

  /** Jumps one step ahead with a fresh clock and runs that step's effects; allowed while paused. */
  skip(payload: unknown): Result {
    return this.deps.requests.once("round:skip", payload, () => {
      this.assertWord(payload, SKIP_WORD);
      this.activeOrRefuse();
      this.skipStep();
      this.changed();
      return { done: this.machine.phase === "ended" ? CLOSED_MESSAGE : `Skipped to ${this.schedule[this.machine.stepIndex]!.label}.` };
    });
  }

  /** One step back. Only the clock and what follows from it move: no money or share changes. */
  back(payload: unknown): Result {
    return this.deps.requests.once("round:back", payload, () => {
      this.assertWord(payload, BACK_WORD);
      this.tick();
      if (this.machine.phase === "waiting") throw new FeedRejected("The round has not started.");
      const ended = this.machine.phase === "ended";
      const target = clock.back(this.machine, this.schedule);
      if (target === this.machine) throw new FeedRejected("This is the first step.");
      this.machine = target;
      this.syncedAt = this.deps.now();
      const step = this.schedule[target.stepIndex]!;
      if (step.kind === "block") this.deps.restarts.forgetAfter(step.session);
      // Going back never asks for interest again, and the bell's break lasts until the organizer resumes.
      this.interestDue = false;
      if (!ended) this.deps.groups.applyBreak(step.kind !== "block");
      this.deps.bank.setMarginOn(step.session === 3);
      this.deps.announce(`The organizers moved the clock back to ${step.label}.`);
      this.changed();
      return { done: `Back to ${step.label}.` };
    });
  }

  /**
   * Returns a session, or with session 0 the whole event, to how it began: money, shares and prices
   * too. The clock is left paused (not started, for the event) and the market on a break.
   */
  restart(payload: unknown): Result {
    return this.deps.requests.once("round:restart", payload, () => {
      this.assertWord(payload, RESTART_WORD);
      const session = isRecord(payload) ? payload.session : undefined;
      if (session !== 0 && session !== 1 && session !== 2 && session !== 3) {
        throw new FeedRejected("Say which session to restart, or the whole event.");
      }
      this.tick();
      if (this.machine.phase === "waiting") throw new FeedRejected("The round has not started.");
      if (session > this.session()!) throw new FeedRejected(`Session ${session} has not started yet.`);
      this.deps.restarts.restore(session);
      this.stop();
      this.machine = clock.restartAt(this.schedule, session);
      this.overrides.clear();
      this.interestDue = false;
      this.deps.groups.applyBreak(true);
      this.deps.bank.setMarginOn(session === 3);
      if (session === 0) this.deps.bots.setOn(false);
      const what = session === 0 ? "The event" : `Session ${session}`;
      this.deps.announce(`${what} has been restarted. Money and shares are back to where they stood when it began.`);
      this.changed();
      return { done: session === 0 ? "The event is restarted. Start the round when ready." : `${what} is restarted and paused. Resume when ready.` };
    });
  }

  /**
   * Ends the current session early: to its intermission, or to the closing bell after the last session.
   * The steps in between never run, so only the target step's effects apply. Allowed while paused.
   */
  endSession(payload: unknown): Result {
    return this.deps.requests.once("round:endSession", payload, () => {
      this.assertWord(payload, END_SESSION_WORD);
      this.activeOrRefuse();
      this.tick();
      const kind = this.schedule[this.machine.stepIndex]!.kind;
      if (kind === "intermission") throw new FeedRejected("The session has already ended; this is its intermission.");
      if (kind === "closing") throw new FeedRejected("The closing bell has rung.");
      const ended = this.session();
      this.machine = clock.endSession(this.machine, this.schedule);
      const step = this.schedule[this.machine.stepIndex]!;
      this.syncedAt = this.deps.now();
      this.enter(step);
      if (step.kind === "closing") {
        this.machine = clock.skip(this.machine, this.schedule);
        this.stop();
      }
      this.changed();
      return { done: this.machine.phase === "ended" ? CLOSED_MESSAGE : `Session ${ended} ended early. ${step.label} has begun.` };
    });
  }

  /** Adds minutes to the current step (at most ROUND_EXTEND_MAX_MS past its end in all). */
  extend(payload: unknown): Result {
    return this.deps.requests.once("round:extend", payload, () => {
      const minutes = isRecord(payload) ? payload.minutes : undefined;
      if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) throw new FeedRejected("Say how many minutes to add.");
      this.tick();
      this.activeOrRefuse();
      if (this.schedule[this.machine.stepIndex]!.kind === "closing") throw new FeedRejected("The closing bell cannot be extended.");
      const extended = clock.extend(this.machine, minutes * 60_000);
      const added = this.machine.elapsedMs - extended.elapsedMs;
      if (added <= 0) throw new FeedRejected(`This step is already extended by ${ROUND_EXTEND_MAX_MS / 60_000} minutes, the most allowed.`);
      this.machine = extended;
      this.changed();
      return { done: `The step is ${+(added / 60_000).toFixed(2)} minutes longer.` };
    });
  }

  /** Rings the closing bell now: the market is on a break for good. */
  close(payload: unknown): Result {
    return this.deps.requests.once("round:close", payload, () => {
      this.assertWord(payload, CLOSE_WORD);
      this.activeOrRefuse();
      // The step cut short is kept, so going back returns to it.
      this.machine = { phase: "ended", stepIndex: this.machine.stepIndex, elapsedMs: 0 };
      this.ring();
      this.stop();
      this.changed();
      return { done: CLOSED_MESSAGE };
    });
  }

  /** Opens one feature ahead of its session, or closes it again, until the next session starts. */
  override(payload: unknown): Result {
    return this.deps.requests.once("round:override", payload, () => {
      if (!this.deps.overrideEnabled) throw new FeedRejected("Round override is switched off on this server.");
      this.assertWord(payload, OVERRIDE_WORD);
      const { feature, on } = payload as Record<string, unknown>;
      if (typeof feature !== "string" || !Object.hasOwn(FEATURE_NAMES, feature)) throw new FeedRejected("Name a feature to override.");
      if (typeof on !== "boolean") throw new FeedRejected("Say whether the feature is opened or closed.");
      this.activeOrRefuse();
      const name = FEATURE_NAMES[feature as FeatureKey];
      if (on) this.overrides.add(feature as FeatureKey);
      else this.overrides.delete(feature as FeatureKey);
      this.changed();
      // The lock and the margin switch are separate, and session 3 is what turns margin on.
      const needsMargin = on && (feature === "loans" || feature === "shorting") && (this.session() ?? 3) < 3;
      const note = needsMargin ? " Margin trading must also be on." : "";
      return { done: `Override: ${name} ${on ? "opened" : "back to the session schedule"}.${note}` };
    });
  }

  /** One look at the clock; the timer calls this every second. */
  tick(): void {
    if (this.machine.phase !== "running") return;
    const now = this.deps.now();
    const delta = (now - this.syncedAt) * this.scale;
    this.syncedAt = now;
    const result = clock.tick(this.machine, this.schedule, delta);
    if (result.began.length === 0 && result.machine.phase === "running") {
      this.machine = result.machine;
      if (now - this.savedAt >= ROUND_SAVE_MS) this.persist();
      return;
    }
    // Effects first, so a block begun on the way to the bell is not refused by the closed market.
    for (const step of result.began) this.enter(step);
    this.machine = result.machine;
    if (this.machine.phase === "ended") this.stop();
    this.changed();
  }

  private startTimer(): void {
    this.stop();
    this.timer = setInterval(() => this.tick(), ROUND_TICK_MS);
  }

  /** The step after this one, with a fresh clock: its effects run now, even while paused. */
  private skipStep(): void {
    this.machine = clock.skip(this.machine, this.schedule);
    if (this.machine.phase === "ended") {
      this.ring();
      return this.stop();
    }
    const step = this.schedule[this.machine.stepIndex]!;
    this.syncedAt = this.deps.now();
    this.enter(step);
    // Landing on the closing bell rings it at once rather than a second later.
    if (step.kind === "closing") {
      this.machine = clock.skip(this.machine, this.schedule);
      this.stop();
    }
  }

  /** The effects of a step beginning. */
  private enter(step: RoundStep): void {
    this.interestDue = interestDueAt(step);
    if (step.kind === "closing") return this.ring();
    // Before the break lifts, so no order of the new session is part of its starting point.
    if (step.kind === "block" && step.block === 1) this.deps.restarts.capture(step.session);
    this.deps.groups.applyBreak(step.kind !== "block");
    if (step.kind !== "block" || step.block !== 1) return;
    // First step of a session: overrides end, features open, margin comes on for the last one.
    this.overrides.clear();
    const opened = featuresFor(step.session).filter((feature) => !featuresFor((step.session - 1) as 1 | 2).includes(feature));
    if (step.session === 3) this.deps.bank.setMarginOn(true);
    this.deps.announce(
      `Session ${step.session} has begun.${opened.length ? ` Now open: ${opened.map((feature) => FEATURE_NAMES[feature]).join(", ")}.` : ""}`,
    );
  }

  private ring(): void {
    this.interestDue = false;
    this.deps.groups.applyBreak(true);
    this.deps.announce(CLOSED_MESSAGE);
  }

  private changed(): void {
    this.final = this.machine.phase === "ended" ? (this.final ?? { at: this.deps.now(), teams: this.deps.standings() }) : null;
    this.persist();
    this.deps.onChange();
  }

  private persist(): void {
    this.savedAt = this.deps.now();
    const { phase, stepIndex, elapsedMs } = this.machine;
    const event: SavedRound = { phase, stepIndex, elapsedMs, overrides: [...this.overrides], interestDue: this.interestDue, result: this.final };
    this.deps.ledger.save(event).catch((error: unknown) => console.error("Saving the round failed:", error));
  }

  /** The session the clock is in; none before the round starts. */
  private session(): RoundState["session"] {
    return this.machine.phase === "waiting" ? null : this.schedule[this.machine.stepIndex]!.session;
  }

  private activeOrRefuse(): void {
    if (this.machine.phase !== "running" && this.machine.phase !== "paused") {
      throw new FeedRejected(this.machine.phase === "ended" ? "The round has ended." : "The round has not started.");
    }
  }

  private assertWord(payload: unknown, word: string): void {
    if (!isRecord(payload) || payload.word !== word) throw new FeedRejected(`Type ${word} to confirm.`);
  }
}

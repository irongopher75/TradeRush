import { ROUND_EXTEND_MAX_MS, type RoundStep } from "@trade-rush/shared";

type Session = 1 | 2 | 3;
type Block = 1 | 2 | 3;

export interface RoundConfig {
  sessions: number;
  blocks: number;
  blockMs: number;
  breakMs: number;
  intermissionMs: number;
  /** Optional per-session theme, index 0 is session 1. Carried on the steps, never put in a label. */
  themes?: (string | undefined)[];
}

export interface ScheduledStep extends RoundStep {
  theme?: string;
}

export interface Machine {
  phase: "waiting" | "running" | "paused" | "ended";
  stepIndex: number;
  /** Time spent in the current step. Negative once the step has been extended. */
  elapsedMs: number;
}

/** Per session: block, break, block, break, block; an intermission after all but the last session; the closing bell. */
export function buildSchedule(config: RoundConfig): ScheduledStep[] {
  const steps: ScheduledStep[] = [];
  for (let n = 1; n <= config.sessions; n++) {
    const session = n as Session;
    const theme = config.themes?.[n - 1];
    const add = (step: RoundStep) => steps.push(theme === undefined ? step : { ...step, theme });
    for (let m = 1; m <= config.blocks; m++) {
      add({ kind: "block", session, block: m as Block, label: `Session ${n}, block ${m}`, durationMs: config.blockMs });
      if (m < config.blocks) add({ kind: "break", session, block: m as Block, label: `Session ${n}, break ${m}`, durationMs: config.breakMs });
    }
    if (n < config.sessions) add({ kind: "intermission", session, label: `Intermission after session ${n}`, durationMs: config.intermissionMs });
  }
  steps.push({ kind: "closing", session: config.sessions as Session, label: "Closing bell", durationMs: 0 });
  return steps;
}

export const waiting = (): Machine => ({ phase: "waiting", stepIndex: 0, elapsedMs: 0 });

export const start = (m: Machine): Machine => (m.phase === "waiting" ? { phase: "running", stepIndex: 0, elapsedMs: 0 } : m);
export const pause = (m: Machine): Machine => (m.phase === "running" ? { ...m, phase: "paused" } : m);
export const resume = (m: Machine): Machine => (m.phase === "paused" ? { ...m, phase: "running" } : m);

/** Time left in the current step. */
export const remaining = (m: Machine, schedule: readonly RoundStep[]): number =>
  m.phase === "waiting" || m.phase === "ended" ? 0 : Math.max(0, schedule[m.stepIndex]!.durationMs - m.elapsedMs);

/**
 * Moves the clock on while running, crossing as many steps as the delta covers (overshoot carries over).
 * `began` lists every step entered, in order; the zero-length closing step ends the round at once.
 */
export function tick(m: Machine, schedule: readonly RoundStep[], deltaMs: number): { machine: Machine; began: RoundStep[] } {
  if (m.phase !== "running") return { machine: m, began: [] };
  const began: RoundStep[] = [];
  let { stepIndex, elapsedMs } = m;
  elapsedMs += deltaMs;
  while (elapsedMs >= schedule[stepIndex]!.durationMs) {
    if (stepIndex === schedule.length - 1) return { machine: { phase: "ended", stepIndex, elapsedMs: 0 }, began };
    elapsedMs -= schedule[stepIndex]!.durationMs;
    stepIndex += 1;
    began.push(schedule[stepIndex]!);
  }
  return { machine: { phase: "running", stepIndex, elapsedMs }, began };
}

/**
 * One step back with a fresh clock, in the same phase. After the bell the round is paused: at the last
 * step when the bell rang on time, else at the step it cut short.
 */
export function back(m: Machine, schedule: readonly RoundStep[]): Machine {
  if (m.phase === "waiting") return m;
  if (m.phase === "ended" && schedule[m.stepIndex]!.kind !== "closing") return { phase: "paused", stepIndex: m.stepIndex, elapsedMs: 0 };
  if (m.stepIndex === 0) return m;
  return { phase: m.phase === "ended" ? "paused" : m.phase, stepIndex: m.stepIndex - 1, elapsedMs: 0 };
}

/** Where a restart leaves the clock: the session's first step, paused; session 0 is before the start. */
export function restartAt(schedule: readonly RoundStep[], session: number): Machine {
  if (session === 0) return waiting();
  return { phase: "paused", stepIndex: schedule.findIndex((step) => step.session === session), elapsedMs: 0 };
}

/** Jumps to the next step with a fresh clock; skipping the closing bell ends the round. */
export function skip(m: Machine, schedule: readonly RoundStep[]): Machine {
  if (m.phase !== "running" && m.phase !== "paused") return m;
  if (m.stepIndex === schedule.length - 1) return { phase: "ended", stepIndex: m.stepIndex, elapsedMs: 0 };
  return { ...m, stepIndex: m.stepIndex + 1, elapsedMs: 0 };
}

/**
 * Jumps to the end of the current session, with a fresh clock: its intermission, or the closing bell
 * after the last session. Nothing changes while waiting or ended, or when the clock is already in an
 * intermission or at the bell (there is no session left to end).
 */
export function endSession(m: Machine, schedule: readonly RoundStep[]): Machine {
  if (m.phase !== "running" && m.phase !== "paused") return m;
  const kind = schedule[m.stepIndex]!.kind;
  if (kind === "intermission" || kind === "closing") return m;
  const target = schedule.findIndex((step, index) => index > m.stepIndex && (step.kind === "intermission" || step.kind === "closing"));
  return target < 0 ? m : { ...m, stepIndex: target, elapsedMs: 0 };
}

/** Adds time to the current step, never more than ROUND_EXTEND_MAX_MS past its scheduled end. */
export const extend = (m: Machine, ms: number): Machine =>
  ms > 0 && (m.phase === "running" || m.phase === "paused") ? { ...m, elapsedMs: Math.max(-ROUND_EXTEND_MAX_MS, m.elapsedMs - ms) } : m;

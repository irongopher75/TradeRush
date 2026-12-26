import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  BACK_WORD,
  CLOSED_MESSAGE,
  CLOSE_WORD,
  END_SESSION_WORD,
  HARD_STOP_WORD,
  OVERRIDE_WORD,
  RESTART_WORD,
  ROUND_EXTEND_MAX_MS,
  SKIP_WORD,
  type AdminResult,
  type FeatureKey,
  type RoundState,
} from "@trade-rush/shared";
import { Badge, Button, Card, TextField, placeholder, spokenLoading } from "@trade-rush/ui";
import { useFocusRescue } from "../../hooks/useFocusRescue";
import { useTimeLeft } from "../../hooks/useRound";
import { formatCountdown } from "../../lib/format";
import { AnswerLine } from "../MarketControls/AnswerLine";
import { ConfirmStep } from "../MarketControls/ConfirmStep";
import type { OrganizerSend } from "../MarketControls/MarketControls";
import { OFFLINE, answerOf, type Answer } from "../MarketControls/answer";
import { TypedConfirm } from "../TypedConfirm/TypedConfirm";
import styles from "./RoundCard.module.css";

export interface RoundCardProps {
  /** Null until the server's first snapshot; the last one stays while offline. */
  round: RoundState | null;
  tradingOpen: boolean;
  connected: boolean;
  send: OrganizerSend;
  /** Takes the organizer to the Interest panel; nothing is charged from here. */
  onInterest: () => void;
}

/** The question open on screen, with what it was asked about. */
type Asking =
  | { kind: "start" | "pause" | "resume" | "skip" | "close" | "endSession" | "hardStop" | "back" }
  /** Session 0 is the whole event. */
  | { kind: "restart"; session: number }
  | { kind: "extend"; minutes: number; step: string }
  | { kind: "override"; feature: FeatureKey; on: boolean };

const PHASES: Record<RoundState["phase"], string> = {
  waiting: "Waiting",
  running: "Running",
  paused: "Paused",
  ended: "Ended",
};
const FEATURES: Record<FeatureKey, string> = {
  rumours: "rumours",
  dividends: "dividends",
  loans: "loans",
  shorting: "short selling",
  mergers: "mergers",
};
const MAX_EXTEND = ROUND_EXTEND_MAX_MS / 60_000;
const BAD_MINUTES = `Enter whole minutes from 1 to ${MAX_EXTEND}.`;
const NOT_OPEN = "Open the market before starting the round.";

const overrideLabel = (feature: FeatureKey, on: boolean) => `${on ? "Open" : "Reset"} ${FEATURES[feature]}`;

/** The event clock: where the round is, what comes next, and the organizer's controls over it. */
export function RoundCard({ round, tradingOpen, connected, send, onInterest }: RoundCardProps) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<Answer>();
  const [minutesText, setMinutesText] = useState("");
  const reasonId = useId();
  const controlsId = useId();
  const startId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const rescue = useFocusRescue(() => titleRef.current);
  const timeLeftMs = useTimeLeft(round, round?.remainingMs ?? 0, round?.phase === "running");

  // A question about one step must not be answered about the next.
  useEffect(() => setAsking(null), [round?.phase, round?.stepIndex]);

  async function run(call: () => Promise<AdminResult>) {
    if (pending) return;
    setPending(true);
    setAnswer(undefined);
    const result = await call();
    setPending(false);
    setAnswer(answerOf(result));
    setAsking(null);
    return result;
  }

  const card = (body: ReactNode) => (
    <div className={styles.panel}>
      <Card title="Round" titleRef={titleRef}>
        <span className={styles.marks}>{!connected && round && <Badge tone="warn">Not live</Badge>}</span>
        {body}
      </Card>
    </div>
  );

  if (!round) {
    return card(
      <div className={styles.body}>
        {spokenLoading}
        <div className={styles.clock}>
          <p className={styles.time}>{placeholder}</p>
          <p className={styles.note}>{placeholder}</p>
        </div>
      </div>,
    );
  }

  const offline = connected ? undefined : OFFLINE;
  const held = Boolean(offline) || pending;
  const active = round.phase === "running" || round.phase === "paused";
  const minutes = /^\d+$/.test(minutesText.trim()) ? Number(minutesText.trim()) : 0;
  const validMinutes = minutes >= 1 && minutes <= MAX_EXTEND;

  const action = (label: string, ask: Asking, reason?: string) => (
    <Button
      variant="secondary"
      aria-disabled={held || Boolean(reason)}
      aria-describedby={offline ? reasonId : reason ? startId : undefined}
      onClick={() => !reason && setAsking(ask)}
    >
      {label}
    </Button>
  );

  const confirm = (name: string, label: string, text: string, call: () => Promise<AdminResult>) => (
    <ConfirmStep
      name={name}
      confirmLabel={label}
      pending={pending}
      disabledReason={offline}
      onConfirm={() => void run(call)}
      onCancel={() => setAsking(null)}
    >
      <p>{text}</p>
    </ConfirmStep>
  );

  const typed = (word: string, label: string, text: string, call: () => Promise<AdminResult>) => (
    <div className={styles.typed} role="group" aria-label={`Confirm ${label.toLowerCase()}`}>
      <p>{text}</p>
      <TypedConfirm word={word} label={label} pending={pending} disabledReason={offline} onConfirm={() => run(call)} />
      <Button variant="secondary" autoFocus aria-disabled={pending} onClick={() => setAsking(null)}>
        Cancel
      </Button>
    </div>
  );

  const question = (ask: Asking) => {
    switch (ask.kind) {
      case "start":
        return confirm(
          "Confirm start",
          "Start round",
          "Start the event clock and switch the market bots on. Restart event, on this card, undoes a start.",
          () => send("round:start", {}),
        );
      case "pause":
        return confirm("Confirm pause", "Pause round", "Stop the clock. Trading carries on as it is now.", () =>
          send("round:pause", {}),
        );
      case "resume":
        return confirm("Confirm resume", "Resume round", "Start the clock again from the time shown.", () =>
          send("round:resume", {}),
        );
      case "extend":
        return confirm(
          "Confirm extend",
          "Extend step",
          `Add ${ask.minutes} minute${ask.minutes === 1 ? "" : "s"} to ${ask.step}.`,
          async () => {
            const result = await send("round:extend", { minutes: ask.minutes });
            if (result.ok) setMinutesText("");
            return result;
          },
        );
      case "skip":
        return typed(
          SKIP_WORD,
          "Skip step",
          `End ${round.step?.label} now and move on. Back one step returns to it; trades made meanwhile stay.`,
          () => send("round:skip", { word: SKIP_WORD }),
        );
      case "close":
        return typed(
          CLOSE_WORD,
          "Close market",
          "Ring the closing bell now. Trading stops. Back one step reopens the clock if this is a mistake.",
          () => send("round:close", { word: CLOSE_WORD }),
        );
      case "endSession":
        return typed(
          END_SESSION_WORD,
          "End session",
          `End ${round.session ? `session ${round.session}` : "the session"} now. The clock moves to its intermission, or to the closing bell after the last session; the blocks and breaks left in it will not run.`,
          () => send("round:endSession", { word: END_SESSION_WORD }),
        );
      case "hardStop":
        return typed(
          HARD_STOP_WORD,
          "Hard stop",
          "Halt every company until resumed, and pause the round clock, now. Resume trading and the round separately.",
          () => send("admin:hardStop", { word: HARD_STOP_WORD }),
        );
      case "back":
        return typed(
          BACK_WORD,
          "Back one step",
          round.phase === "ended"
            ? "Return to the step the bell cut short. The market stays on a break until you resume the round. No money or shares change."
            : "Move the clock back one step, with its full time. No money or shares change.",
          () => send("round:back", { word: BACK_WORD }),
        );
      case "restart":
        return typed(
          RESTART_WORD,
          ask.session ? `Restart session ${ask.session}` : "Restart event",
          ask.session
            ? `Put every student's money, shares and prices back to where they stood when session ${ask.session} began. Open orders are cancelled and trades since then are undone. The clock waits, paused. News already posted stays.`
            : "Put every student back to the opening position and the clock back to before the start. Open orders, trades and groups are undone. Logins and news already posted stay.",
          () => send("round:restart", { word: RESTART_WORD, session: ask.session }),
        );
      case "override":
        return typed(
          OVERRIDE_WORD,
          overrideLabel(ask.feature, ask.on),
          ask.on
            ? `Open ${FEATURES[ask.feature]} ahead of the schedule, until the next session starts.`
            : `Return ${FEATURES[ask.feature]} to the session schedule. What this session has opened stays open.`,
          () => send("round:override", { feature: ask.feature, on: ask.on, word: OVERRIDE_WORD }),
        );
    }
  };

  const controls = (
    <div key="controls" role="group" aria-labelledby={controlsId} className={styles.events}>
      <h3 id={controlsId}>Event controls</h3>
      {round.phase === "waiting" && (
        <>
          {action("Start round", { kind: "start" }, tradingOpen ? undefined : NOT_OPEN)}
          {!tradingOpen && !offline && (
            <p id={startId} className={styles.note}>
              {NOT_OPEN}
            </p>
          )}
        </>
      )}
      {active && (
        <>
          <div className={styles.buttons}>
            {round.phase === "running"
              ? action("Pause round", { kind: "pause" })
              : action("Resume round", { kind: "resume" })}
            {action("Skip step", { kind: "skip" })}
            {/* An intermission already follows its session. */}
            {round.step?.kind !== "intermission" && action("End session", { kind: "endSession" })}
            {action("Close market", { kind: "close" })}
          </div>
          <form
            className={styles.extend}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (held || !validMinutes || !round.step) return;
              setAsking({ kind: "extend", minutes, step: round.step.label });
            }}
          >
            <TextField
              label="Extra minutes"
              inputMode="numeric"
              autoComplete="off"
              value={minutesText}
              onChange={(event) => setMinutesText(event.target.value)}
              error={minutesText.trim() && !validMinutes ? BAD_MINUTES : undefined}
            />
            <Button
              type="submit"
              variant="secondary"
              aria-disabled={held || !validMinutes}
              aria-describedby={offline ? reasonId : undefined}
            >
              Extend step
            </Button>
          </form>
          {round.overrideAllowed && (
            <div role="group" aria-label="Override locks" className={styles.override}>
              <p className={styles.note}>Override locks, for dry runs.</p>
              <div className={styles.buttons}>
                {(Object.keys(FEATURES) as FeatureKey[]).map((feature) => {
                  const on = !round.unlocked.includes(feature);
                  return (
                    <span key={feature}>{action(overrideLabel(feature, on), { kind: "override", feature, on })}</span>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {round.phase !== "waiting" && (
        <div role="group" aria-label="Go back or restart" className={styles.rewind}>
          <p className={styles.note}>Going back moves the clock only. A restart also puts money, shares and prices back.</p>
          <div className={styles.buttons}>
            {(round.phase === "ended" || round.stepIndex > 0) && action("Back one step", { kind: "back" })}
            {Array.from({ length: round.session ?? 0 }, (_, i) => i + 1).map((session) => (
              <span key={session}>{action(`Restart session ${session}`, { kind: "restart", session })}</span>
            ))}
            {action("Restart event", { kind: "restart", session: 0 })}
          </div>
        </div>
      )}
      {round.phase !== "ended" && (
        <div className={styles.hardStop}>
          <Button
            variant="secondary"
            className={styles.stop}
            aria-disabled={held}
            aria-describedby={offline ? reasonId : undefined}
            onClick={() => setAsking({ kind: "hardStop" })}
          >
            Hard stop
          </Button>
          <p className={styles.note}>Halts every company and pauses the clock at once.</p>
        </div>
      )}
      {offline && (
        <p id={reasonId} className={styles.note}>
          {offline}
        </p>
      )}
    </div>
  );

  return card(
    <div className={styles.body} data-live={connected}>
      <div className={styles.clock}>
        <div className={styles.head}>
          <h3>{round.session ? `Session ${round.session}` : "Not started"}</h3>
          <Badge tone={round.phase === "paused" ? "warn" : "neutral"}>{PHASES[round.phase]}</Badge>
        </div>
        {round.step && (
          <>
            <p className={styles.time}>
              <span data-figure>{formatCountdown(timeLeftMs)}</span> <span className={styles.note}>left</span>
            </p>
            <p>{round.step.label}</p>
          </>
        )}
        {round.phase === "ended" && <p>{CLOSED_MESSAGE}</p>}
        {round.next && <p className={styles.note}>Next: {round.next.label}</p>}
        {round.interestDue && (
          <div className={styles.due}>
            <p>
              <strong>Interest due.</strong> Preview it, then charge it in the Interest panel.
            </p>
            <Button variant="secondary" onClick={onInterest}>
              Go to Interest
            </Button>
          </div>
        )}
      </div>
      <div className={styles.controls}>
        {/* Keyed: both are a div, and React must treat the question as leaving, so the focus is rescued. */}
        {asking ? <div key="question" ref={rescue}>{question(asking)}</div> : controls}
        <AnswerLine answer={answer} />
      </div>
    </div>,
  );
}

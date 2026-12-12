import { useId, useState } from "react";
import { INTEREST_RATE, INTEREST_WORD, type AdminResult, type InterestPayload, type InterestPreview } from "@trade-rush/shared";
import { Button, Card } from "@trade-rush/ui";
import { formatMoney } from "../../lib/format";
import { TypedConfirm } from "../TypedConfirm/TypedConfirm";
import styles from "./InterestPanel.module.css";

export interface InterestPanelProps {
  connected: boolean;
  /** `useOrganizer().send`: one request, a fresh id, never resent. */
  send: (event: "admin:interest", payload: Omit<InterestPayload, "requestId">) => Promise<AdminResult>;
}

type Step =
  | { kind: "idle" }
  | { kind: "previewing" }
  | { kind: "preview"; interest: InterestPreview }
  | { kind: "charging"; interest: InterestPreview };

const RATE = `${Math.round(INTEREST_RATE * 100)}%`;
const OFFLINE = "You are offline. Interest can be previewed and charged once you reconnect.";
const UNREAD = "The server's answer was not understood. Preview again before charging.";
const teams = (count: number) => `${count} team${count === 1 ? "" : "s"}`;

/** Bank interest as the terminal's bank:interest does it: a preview, then the typed word. */
export function InterestPanel({ connected, send }: InterestPanelProps) {
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [answer, setAnswer] = useState<{ ok: boolean; text: string } | null>(null);
  const reasonId = useId();

  async function preview() {
    if (!connected || step.kind !== "idle") return;
    setAnswer(null);
    setStep({ kind: "previewing" });
    const result = await send("admin:interest", { preview: true });
    if (result.ok && "interest" in result) return setStep({ kind: "preview", interest: result.interest });
    setStep({ kind: "idle" });
    setAnswer({ ok: false, text: result.ok ? UNREAD : result.error });
  }

  async function charge() {
    if (!connected || step.kind !== "preview") return;
    setStep({ kind: "charging", interest: step.interest });
    const result = await send("admin:interest", {});
    // Whatever the answer, start over: a new charge must come from a new preview of today's debts.
    setStep({ kind: "idle" });
    setAnswer(result.ok ? { ok: true, text: "done" in result ? result.done : "Interest charged." } : { ok: false, text: result.error });
  }

  const shown = step.kind === "preview" || step.kind === "charging" ? step.interest : null;

  return (
    <Card title="Interest">
      <div className={styles.body}>
        <p className={styles.note}>
          Adds {RATE} of each team&rsquo;s loan to that loan. See who would pay first; a charge cannot be undone.
        </p>
        {shown ? (
          <div className={styles.preview} role="group" aria-label="Interest preview">
            {shown.debtors === 0 ? (
              <p>No team is in debt, so there is nothing to charge.</p>
            ) : (
              <>
                <p>
                  {teams(shown.debtors)} in debt would be charged{" "}
                  <strong data-figure>{formatMoney(shown.total)}</strong> in all, at {RATE}.
                </p>
                <TypedConfirm
                  word={INTEREST_WORD}
                  label="Charge interest"
                  onConfirm={charge}
                  pending={step.kind === "charging"}
                  disabledReason={connected ? undefined : OFFLINE}
                />
              </>
            )}
            <Button
              variant="secondary"
              aria-disabled={step.kind === "charging"}
              onClick={() => setStep({ kind: "idle" })}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            variant="secondary"
            pending={step.kind === "previewing"}
            aria-disabled={!connected}
            aria-describedby={connected ? undefined : reasonId}
            onClick={() => void preview()}
          >
            Preview interest
          </Button>
        )}
        {!connected && !shown && (
          <p id={reasonId} className={styles.note}>
            {OFFLINE}
          </p>
        )}
        {/* Always here, so what it comes to say is read out. */}
        <p role="status" className={styles.answer}>
          {answer?.ok ? answer.text : null}
        </p>
        {answer && !answer.ok && (
          <p role="alert" className={styles.error}>
            {answer.text}
          </p>
        )}
      </div>
    </Card>
  );
}

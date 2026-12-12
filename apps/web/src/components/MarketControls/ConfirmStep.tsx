import { useId, type ReactNode } from "react";
import { Button } from "@trade-rush/ui";
import styles from "./ConfirmStep.module.css";

export interface ConfirmStepProps {
  /** Names the step for a screen reader: "Confirm break". */
  name: string;
  /** What will happen, in the words the terminal shows before it asks. */
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  pending: boolean;
  /** Why confirming is not possible now, e.g. offline. Holds the confirm button. */
  disabledReason?: string;
  /** For halts and breaks: the warning edge, never the loss red. */
  warn?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The one question the terminal asks (Send this? y/N), asked in place. Cancel takes the focus. */
export function ConfirmStep({
  name,
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  pending,
  disabledReason,
  warn = false,
  onConfirm,
  onCancel,
}: ConfirmStepProps) {
  const reasonId = useId();
  return (
    <div className={styles.step} data-warn={warn || undefined} role="group" aria-label={name}>
      <div className={styles.what}>{children}</div>
      <div className={styles.actions}>
        <Button variant="secondary" autoFocus aria-disabled={pending} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button
          variant="primary"
          pending={pending}
          aria-disabled={Boolean(disabledReason)}
          aria-describedby={disabledReason ? reasonId : undefined}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
      {disabledReason && (
        <p id={reasonId} className={styles.note}>
          {disabledReason}
        </p>
      )}
    </div>
  );
}

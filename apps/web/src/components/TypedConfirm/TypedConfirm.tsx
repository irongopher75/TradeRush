import { useId, useState, type FormEvent } from "react";
import { Button, TextField } from "@trade-rush/ui";
import styles from "./TypedConfirm.module.css";

export interface TypedConfirmProps {
  /** What must be typed, exactly as the terminal asks for it, e.g. `OPEN_WORD`. */
  word: string;
  /** The action's name, on its button: "Open market". */
  label: string;
  /** Runs once per typed word; the field empties when it settles. */
  onConfirm: () => unknown;
  /** The action awaits the server's answer. */
  pending?: boolean;
  /** Why the action cannot be used now. Holds the button and is shown under it. */
  disabledReason?: string;
}

/** Spaces around it aside, the word as typed must be the word, case included. */
export const matchesWord = (typed: string, word: string): boolean => typed.trim() === word;

/** A gate for an action with no undo: its button acts only once the word is typed. */
export function TypedConfirm({ word, label, onConfirm, pending = false, disabledReason }: TypedConfirmProps) {
  const [typed, setTyped] = useState("");
  const reasonId = useId();
  const ready = matchesWord(typed, word) && !disabledReason;

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (!ready || pending) return;
    try {
      await onConfirm();
    } finally {
      setTyped("");
    }
  }

  return (
    <form className={styles.gate} onSubmit={confirm} noValidate>
      <TextField
        label={`Type ${word} to confirm`}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        value={typed}
        readOnly={pending}
        onChange={(event) => setTyped(event.target.value)}
      />
      <Button
        type="submit"
        variant="primary"
        pending={pending}
        aria-disabled={!ready}
        aria-describedby={disabledReason ? reasonId : undefined}
      >
        {label}
      </Button>
      {disabledReason && (
        <p id={reasonId} className={styles.note}>
          {disabledReason}
        </p>
      )}
    </form>
  );
}

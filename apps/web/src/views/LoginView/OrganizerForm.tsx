import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ORGANIZER_PASSPHRASE_MAX,
  ORGANIZER_PASSPHRASE_MIN,
  TEAM_NAME_MAX,
  TEAM_NAME_MIN,
} from "@trade-rush/shared";
import { Button, TextField } from "@trade-rush/ui";
import { apiClient, type ApiError } from "../../lib/apiClient";
import { sessionStore } from "../../store/sessionStore";
import styles from "./LoginView.module.css";

interface Errors {
  name?: string;
  passphrase?: string;
  form?: string;
}

/** The organizer's half of the login card: the same look as team login, with a way back. */
export function OrganizerForm({ onBack }: { onBack: () => void }) {
  const [name, setName] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const passphraseField = useRef<HTMLInputElement>(null);
  const organizerName = name.trim();

  useEffect(() => nameField.current?.focus(), []);

  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setErrors({});
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const found: Errors = {
      name:
        organizerName.length < TEAM_NAME_MIN
          ? `Use at least ${TEAM_NAME_MIN} characters.`
          : undefined,
      passphrase:
        passphrase.length < ORGANIZER_PASSPHRASE_MIN
          ? `Use at least ${ORGANIZER_PASSPHRASE_MIN} characters.`
          : undefined,
    };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    setSending(true);
    try {
      const session = await apiClient.organizerLogin(organizerName, passphrase);
      sessionStore.set(() => session);
    } catch (error) {
      const { status, message } = error as ApiError;
      setSending(false);
      setErrors({ form: message });
      if (status === 401) {
        // A wrong passphrase is retyped; the name stays.
        setPassphrase("");
        passphraseField.current?.focus();
      }
    }
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <TextField
        ref={nameField}
        label="Organizer name"
        value={name}
        onChange={(event) => edit(setName)(event.target.value)}
        error={errors.name}
        maxLength={TEAM_NAME_MAX}
        readOnly={sending}
        autoComplete="username"
        spellCheck={false}
      />
      <TextField
        ref={passphraseField}
        label="Passphrase"
        type="password"
        value={passphrase}
        onChange={(event) => edit(setPassphrase)(event.target.value)}
        hint={`${ORGANIZER_PASSPHRASE_MIN} to ${ORGANIZER_PASSPHRASE_MAX} characters.`}
        error={errors.passphrase}
        maxLength={ORGANIZER_PASSPHRASE_MAX}
        readOnly={sending}
        autoComplete="current-password"
      />
      {errors.form && (
        <p className={styles.notice} role="alert">
          {errors.form}
        </p>
      )}
      <Button variant="primary" type="submit" pending={sending}>
        Log in as organizer
      </Button>
      <Button variant="secondary" type="button" onClick={onBack} disabled={sending}>
        Back to team login
      </Button>
    </form>
  );
}

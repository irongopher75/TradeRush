import { useState, type FormEvent } from "react";
import { PIN_LENGTH, STARTING_VALUE, TEAM_NAME_MAX, TEAM_NAME_MIN } from "@trade-rush/shared";
import { Button, Card, TextField } from "@trade-rush/ui";
import { useNameStatus } from "../../hooks/useNameStatus";
import { apiClient, type ApiError } from "../../lib/apiClient";
import { sessionStore } from "../../store/sessionStore";
import styles from "./LoginView.module.css";

const NAME_RULES = `${TEAM_NAME_MIN} to ${TEAM_NAME_MAX} characters: letters, numbers, spaces and . - _ ' &`;
// The server's own words for a 409, shown as soon as the name check finds the same thing.
const NAME_TAKEN = "This name is taken. Enter its PIN to log in, or choose another name.";
const MAYBE_CREATED =
  "Your first try may have created this team. Press Log in to use the same PIN.";

interface Errors {
  name?: string;
  pin?: string;
  pinAgain?: string;
  form?: string;
}

const digits = (value: string) => value.replace(/\D/g, "");

export function LoginView() {
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [pinAgain, setPinAgain] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  /** A name whose registration got no answer, so it may exist. */
  const [unsureName, setUnsureName] = useState<string | null>(null);
  const teamName = name.trim();
  const lookup = useNameStatus(teamName);

  const taken = lookup.status?.taken === true;
  const closed = lookup.status?.taken === false && !lookup.status.registrationOpen;
  const refusedName = lookup.error?.status === 400 ? lookup.error.message : undefined;
  const failedCheck = refusedName ? undefined : lookup.error?.message;
  const notice =
    errors.form ??
    (closed
      ? "Registration is closed."
      : taken && unsureName === teamName
        ? MAYBE_CREATED
        : failedCheck);

  // An alert that already explains the taken name replaces the hint saying the same.
  const showTaken = taken && notice !== NAME_TAKEN && notice !== MAYBE_CREATED;

  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setErrors({});
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Errors = {
      name:
        teamName.length < TEAM_NAME_MIN ? `Use at least ${TEAM_NAME_MIN} characters.` : undefined,
      pin: pin.length < PIN_LENGTH ? `Enter ${PIN_LENGTH} digits.` : undefined,
    };
    if (!taken && !found.pin && pin !== pinAgain) found.pinAgain = "The PINs do not match.";
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    setSending(true);
    try {
      const send = taken ? apiClient.login : apiClient.register;
      const session = await send({ teamName, pin });
      sessionStore.set(() => session);
    } catch (error) {
      const { status, message } = error as ApiError;
      setSending(false);
      if (!taken) {
        if (status === 409) lookup.markTaken();
        if (status === 403) lookup.recheck();
        // After a try with no answer, what the name check says explains these better.
        if ((status === 409 || status === 403) && unsureName === teamName) return;
        if (status === 0 || status >= 500) setUnsureName(teamName);
      }
      setErrors({ form: message });
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.column}>
        <h1>Trade Rush</h1>
        <p className={styles.intro}>
          Create a team, start with ₹{STARTING_VALUE.toLocaleString("en-IN")} in cash and shares,
          and trade.
        </p>
        <Card>
          <form className={styles.form} onSubmit={submit} noValidate>
            <TextField
              label="Team name"
              value={name}
              onChange={(event) => edit(setName)(event.target.value)}
              hint={showTaken ? NAME_TAKEN : NAME_RULES}
              error={errors.name ?? refusedName}
              maxLength={TEAM_NAME_MAX}
              readOnly={sending}
              autoComplete="username"
              spellCheck={false}
            />
            <TextField
              label="PIN"
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(event) => edit(setPin)(digits(event.target.value))}
              hint={taken ? `${PIN_LENGTH} digits.` : `${PIN_LENGTH} digits. You log in with it.`}
              error={errors.pin}
              maxLength={PIN_LENGTH}
              readOnly={sending}
              autoComplete={taken ? "current-password" : "new-password"}
            />
            {!taken && (
              <TextField
                label="PIN again"
                type="password"
                inputMode="numeric"
                value={pinAgain}
                onChange={(event) => edit(setPinAgain)(digits(event.target.value))}
                error={errors.pinAgain}
                maxLength={PIN_LENGTH}
                readOnly={sending}
                autoComplete="new-password"
              />
            )}
            {notice && (
              <p className={styles.notice} role="alert">
                {notice}
              </p>
            )}
            {failedCheck && (
              <Button variant="secondary" type="button" onClick={lookup.recheck}>
                Try again
              </Button>
            )}
            <Button
              variant="primary"
              type="submit"
              pending={sending || lookup.checking}
              disabled={closed || Boolean(lookup.error)}
            >
              {lookup.checking ? "Checking name" : taken ? "Log in" : "Create team"}
            </Button>
          </form>
        </Card>
      </div>
    </main>
  );
}

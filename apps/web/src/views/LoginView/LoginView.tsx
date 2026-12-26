import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  JOIN_CODE_LENGTH,
  JOIN_CODE_REFUSED,
  NAME_TAKEN,
  PIN_LENGTH,
  REGISTRATION_PAUSED_MESSAGE,
  TEAM_NAME_MAX,
  TEAM_NAME_MIN,
  normalizeJoinCode,
} from "@trade-rush/shared";
import { Button, TextField } from "@trade-rush/ui";
import { BorrowingGuide } from "../../components/BorrowingGuide/BorrowingGuide";
import { EventDay } from "../../components/EventDay/EventDay";
import { GameRules } from "../../components/GameRules/GameRules";
import { MarketDemo } from "../../components/MarketDemo/MarketDemo";
import { OpeningAccount } from "../../components/OpeningAccount/OpeningAccount";
import { useFocusRescue } from "../../hooks/useFocusRescue";
import { useNameStatus } from "../../hooks/useNameStatus";
import { apiClient, type ApiError } from "../../lib/apiClient";
import { useStore } from "../../store/createStore";
import { logoutNotice, sessionStore } from "../../store/sessionStore";
import styles from "./LoginView.module.css";
import { OrganizerForm } from "./OrganizerForm";

const NAME_RULES = `${TEAM_NAME_MIN} to ${TEAM_NAME_MAX} characters: letters, numbers, spaces and . - _ ' &`;
const MAYBE_CREATED =
  "Your first try may have created this team. Press Log in to use the same PIN.";

interface Errors {
  name?: string;
  pin?: string;
  pinAgain?: string;
  joinCode?: string;
  form?: string;
}

const digits = (value: string) => value.replace(/\D/g, "");

/** The front page: what the game is, then the form that registers a team or logs one in. */
export function LoginView() {
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [pinAgain, setPinAgain] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const [organizer, setOrganizer] = useState(false);
  const organizerEntry = useRef<HTMLButtonElement>(null);
  const leftOrganizer = useRef(false);
  /** A name whose registration got no answer, so it may exist. */
  const [unsureName, setUnsureName] = useState<string | null>(null);
  const teamName = name.trim();
  const lookup = useNameStatus(teamName);
  const entry = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const pinField = useRef<HTMLInputElement>(null);
  const joinCodeField = useRef<HTMLInputElement | null>(null);
  // Each can leave the form while it holds the focus.
  const pinAgainRef = useFocusRescue(() => pinField.current);
  const rescueJoinCode = useFocusRescue(() => pinField.current);
  const joinCodeRef = useCallback(
    (element: HTMLInputElement | null) => {
      joinCodeField.current = element;
      rescueJoinCode(element);
    },
    [rescueJoinCode],
  );
  const retryRef = useFocusRescue(() => nameField.current);

  // The form is at the end of a long page: a link to it, and why a session ended, open on it.
  useEffect(() => {
    if (window.location.hash === "#register" || logoutNotice.get()) {
      entry.current?.scrollIntoView({ behavior: "instant" });
    }
  }, []);

  // Back to team login: the focus goes to where the person came from.
  useEffect(() => {
    if (!organizer && leftOrganizer.current) organizerEntry.current?.focus();
  }, [organizer]);

  const taken = lookup.status?.taken === true;
  const closed = lookup.status?.taken === false && !lookup.status.registrationOpen;
  const refusedName = lookup.error?.status === 400 ? lookup.error.message : undefined;
  const failedCheck = refusedName ? undefined : lookup.error?.message;
  const notice =
    errors.form ??
    (closed
      ? lookup.status?.registrationPaused
        ? REGISTRATION_PAUSED_MESSAGE
        : "Registration is closed."
      : taken && unsureName === teamName
        ? MAYBE_CREATED
        : failedCheck);

  // An alert that already explains the taken name replaces the hint saying the same.
  // Why the last session ended (a suspension), until the next attempt to log in.
  const endedBecause = useStore(logoutNotice, (stored) => stored);
  const showTaken = taken && notice !== NAME_TAKEN && notice !== MAYBE_CREATED;

  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setErrors({});
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || lookup.checking) return;
    logoutNotice.set(() => null);
    const found: Errors = {
      name:
        teamName.length < TEAM_NAME_MIN ? `Use at least ${TEAM_NAME_MIN} characters.` : undefined,
      pin: pin.length < PIN_LENGTH ? `Enter ${PIN_LENGTH} digits.` : undefined,
    };
    if (!taken && !found.pin && pin !== pinAgain) found.pinAgain = "The PINs do not match.";
    const code = normalizeJoinCode(joinCode);
    if (!taken && code.length !== JOIN_CODE_LENGTH) {
      found.joinCode = `Enter the ${JOIN_CODE_LENGTH} letters and numbers on your card.`;
    }
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    setSending(true);
    try {
      const session = await (taken
        ? apiClient.login({ teamName, pin })
        : apiClient.register({ teamName, pin, joinCode: code }));
      sessionStore.set(() => session);
    } catch (error) {
      const { status, message } = error as ApiError;
      setSending(false);
      if (!taken) {
        if (status === 409) lookup.markTaken();
        if (message === JOIN_CODE_REFUSED) {
          // An unanswered first try may be what used the code: then the name is found taken.
          if (unsureName === teamName) lookup.recheck();
          joinCodeField.current?.focus();
          return setErrors({ joinCode: message });
        }
        if (status === 403) {
          lookup.recheck();
          // The button is about to be shut, which would drop the focus it holds.
          nameField.current?.focus();
        }
        // After a try with no answer, what the name check says explains these better.
        if ((status === 409 || status === 403) && unsureName === teamName) return;
        if (status === 0 || status >= 500) setUnsureName(teamName);
      }
      setErrors({ form: message });
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.top}>
        <header className={styles.header}>
          <span className={styles.wordmark}>Trade Rush</span>
          <nav className={styles.nav} aria-label="On this page">
            <a href="#day">The day</a>
            <a href="#borrowing">Borrowing</a>
            <a href="#rules">Rules</a>
            <a href="#register" className={styles.toForm}>
              Register or log in
            </a>
          </nav>
        </header>
        <div className={styles.hero}>
          <h1>
            Nothing moves until <br />
            someone trades.
          </h1>
          <p className={styles.lead}>
            Trade Rush is a stock market game for techfest, with six invented companies and no real
            market data. Black blocks are buyers, white blocks are sellers, and the row underneath
            is yours. Trade a few and watch the price go.
          </p>
        </div>
        <MarketDemo />
      </div>
      <EventDay />
      <BorrowingGuide />
      <GameRules />
      <section ref={entry} id="register" className={styles.entry}>
        <div className={styles.columns}>
          <div className={styles.ways}>
            <h2 className={styles.heading}>{organizer ? "Organizer login" : "Register a team"}</h2>
            <p className={styles.lead}>
              {organizer
                ? "Organizers log in with a name and passphrase."
                : `Pick a name and a ${PIN_LENGTH}-digit PIN, and enter the join code from your card. Registration closes when the market opens. If you already have a team, its name and PIN log you in.`}
            </p>
            {organizer ? (
              <OrganizerForm
                onBack={() => {
                  leftOrganizer.current = true;
                  setOrganizer(false);
                }}
              />
            ) : (
              <>
                {/* Always here, so that what it comes to say is read out. */}
                <p role="status" data-sr-only>
                  {showTaken && "That name is taken, so this form now logs in. Enter its PIN."}
                </p>
                {endedBecause && (
                  <p className={styles.notice} role="alert">
                    {endedBecause}
                  </p>
                )}
                <form className={styles.form} onSubmit={submit} noValidate>
                  <TextField
                    ref={nameField}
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
                    ref={pinField}
                    label="PIN"
                    type="password"
                    inputMode="numeric"
                    value={pin}
                    onChange={(event) => edit(setPin)(digits(event.target.value))}
                    hint={
                      taken ? `${PIN_LENGTH} digits.` : `${PIN_LENGTH} digits. You log in with it.`
                    }
                    error={errors.pin}
                    maxLength={PIN_LENGTH}
                    readOnly={sending}
                    autoComplete={taken ? "current-password" : "new-password"}
                  />
                  {!taken && (
                    <TextField
                      ref={pinAgainRef}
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
                  {!taken && (
                    <TextField
                      ref={joinCodeRef}
                      label="Join code"
                      value={joinCode}
                      onChange={(event) => edit(setJoinCode)(event.target.value)}
                      hint="From the card you were given. It works once."
                      error={errors.joinCode}
                      // Room for the dash and a stray space.
                      maxLength={JOIN_CODE_LENGTH + 4}
                      readOnly={sending}
                      autoCapitalize="characters"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  )}
                  {notice && (
                    <p className={styles.notice} role="alert">
                      {notice}
                    </p>
                  )}
                  {failedCheck && (
                    <Button
                      ref={retryRef}
                      variant="secondary"
                      type="button"
                      onClick={lookup.recheck}
                    >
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
                <Button
                  ref={organizerEntry}
                  className={styles.organizer}
                  variant="secondary"
                  type="button"
                  onClick={() => setOrganizer(true)}
                >
                  Organizer login
                </Button>
              </>
            )}
          </div>
          {!organizer && (
            <div className={styles.opening}>
              <OpeningAccount owner={taken ? "A new team" : teamName || "Your team"} />
            </div>
          )}
        </div>
        <p className={styles.invented}>
          Every company in Trade Rush is invented and every rupee is virtual.
        </p>
      </section>
    </main>
  );
}

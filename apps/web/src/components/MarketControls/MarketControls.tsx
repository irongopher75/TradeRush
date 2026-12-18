import { useId, useState, type ReactNode } from "react";
import {
  CLOSED_MESSAGE,
  LOAN_LIMIT,
  MANUAL_HALT_MAX_MINUTES,
  OPEN_WORD,
  SHORT_LIMIT,
  type AdminResult,
  type Company,
  type Halt,
  type OrganizerState,
} from "@trade-rush/shared";
import { Badge, Button, Card, TextField, placeholder, spokenLoading } from "@trade-rush/ui";
import type { useOrganizer } from "../../hooks/useOrganizer";
import { formatMoney, formatTime } from "../../lib/format";
import { TypedConfirm } from "../TypedConfirm/TypedConfirm";
import { AnswerLine } from "./AnswerLine";
import { ConfirmStep } from "./ConfirmStep";
import { OFFLINE, answerOf, type Answer } from "./answer";
import styles from "./MarketControls.module.css";

export type OrganizerSend = ReturnType<typeof useOrganizer>["send"];

export interface MarketControlsProps {
  /** Null until the server's first snapshot; the last one stays while offline. */
  state: OrganizerState | null;
  /** Null while loading: a single company cannot be halted until they are here. */
  companies: Company[] | null;
  connected: boolean;
  send: OrganizerSend;
}

type Row = "open" | "registration" | "break" | "margin" | "bots" | "halts";

/** The question open on screen, with what it was asked about, so a later snapshot cannot change it. */
type Asking =
  | { row: "break" | "margin" | "bots"; on: boolean }
  | { row: "registration"; open: boolean }
  | { row: "halts"; kind: "halt"; stockId?: string; minutes: number | null }
  | { row: "halts"; kind: "resume"; stockId?: string };

const REGISTRATION_TEXT = {
  true: "Resume registration: teams can register again, until the market is opened.",
  false: "Pause registration: no new team can register until you resume it. Teams already registered are not affected.",
} as const;
const OPENED = "The market is open. Registration is closed.";
const NO_TARGET = "Choose a company, or all companies.";
const BAD_MINUTES = `Enter whole minutes from 1 to ${MANUAL_HALT_MAX_MINUTES}, or leave it empty.`;

/** The terminal's own words before it asks, for each switch. */
const SWITCH_TEXT = {
  break: {
    true: "Start a market break: every new order is refused, from teams, bots and margin calls. Cancels, loans and repayments still work.",
    false: "End the market break: orders are accepted again. Halts stay as they are.",
  },
  margin: {
    true: `Margin trading: ON — teams may borrow up to ${formatMoney(LOAN_LIMIT)} and short up to ${formatMoney(SHORT_LIMIT)}.`,
    false: "Margin trading: OFF — no new loans or short sales; repaying, covering and margin calls still work.",
  },
  bots: {
    true: "Market bots: ON — both trade again through the same order path as teams.",
    false: "Market bots: OFF — both stop trading and their waiting orders are cancelled.",
  },
} as const;

/** Null for until resumed (left empty); NaN unless whole minutes from 1 to the most a halt may last. */
export function toMinutes(text: string): number | null {
  const typed = text.trim();
  if (!typed) return null;
  const minutes = /^\d+$/.test(typed) ? Number(typed) : NaN;
  return minutes >= 1 && minutes <= MANUAL_HALT_MAX_MINUTES ? minutes : NaN;
}

export const haltText = (what: string, minutes: number | null): string =>
  `Halt ${what} ${minutes === null ? "until resumed" : `for ${minutes} minute${minutes === 1 ? "" : "s"}`}.`;

const describe = (companies: Company[] | null, stockId: string | undefined) => {
  if (stockId === undefined) return "all companies";
  const company = companies?.find(({ id }) => id === stockId);
  return company ? `${company.symbol} (${company.name})` : "this company";
};

interface SectionProps {
  title: string;
  /** Null while loading. */
  status: { text: string; warn?: boolean } | null;
  answer?: Answer;
  children?: ReactNode;
}

function Section({ title, status, answer, children }: SectionProps) {
  const id = useId();
  return (
    <section className={styles.row} aria-labelledby={id}>
      <div className={styles.head}>
        <h3 id={id}>{title}</h3>
        {status ? <Badge tone={status.warn ? "warn" : "neutral"}>{status.text}</Badge> : placeholder}
      </div>
      {children}
      {status && <AnswerLine answer={answer} />}
    </section>
  );
}

function HaltList({ halts, companies, onResume, held }: {
  halts: Halt[];
  companies: Company[] | null;
  onResume: (stockId?: string) => void;
  held: string | undefined;
}) {
  if (halts.length === 0) return <p className={styles.note}>No company is halted.</p>;
  const symbol = (stockId: string) => companies?.find(({ id }) => id === stockId)?.symbol ?? "Company";
  return (
    <>
      <ul className={styles.halts} aria-label="Halted companies">
        {halts.map(({ stockId, until, reason }) => (
          <li key={stockId}>
            <span className={styles.halted}>
              <strong>{symbol(stockId)}</strong>
              <span className={styles.note}>
                {reason === "breaker" ? "Circuit breaker" : "Organizer halt"},{" "}
                {until === null ? "until resumed" : `until ${formatTime(until)}`}
              </span>
            </span>
            <Button
              variant="secondary"
              aria-label={`Resume ${symbol(stockId)}`}
              aria-disabled={Boolean(held)}
              onClick={() => onResume(stockId)}
            >
              Resume
            </Button>
          </li>
        ))}
      </ul>
      {halts.length > 1 && (
        <Button variant="secondary" aria-disabled={Boolean(held)} onClick={() => onResume()}>
          Resume all
        </Button>
      )}
    </>
  );
}

/** Opening, the break, margin, bots and halts: each shows its state from the snapshot and the server's answer. */
export function MarketControls({ state, companies, connected, send }: MarketControlsProps) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const [pending, setPending] = useState<Partial<Record<Row, boolean>>>({});
  const [answers, setAnswers] = useState<Partial<Record<Row, Answer>>>({});
  /** A company's id, "all", or null before one is chosen. */
  const [target, setTarget] = useState<string | null>(null);
  const [minutesText, setMinutesText] = useState("");
  const minutesId = useId();
  const reasonIds = { break: useId(), margin: useId(), bots: useId(), halt: useId(), registration: useId() };

  async function run(row: Row, call: () => Promise<AdminResult>, done?: string) {
    if (pending[row]) return;
    setPending((all) => ({ ...all, [row]: true }));
    setAnswers((all) => ({ ...all, [row]: undefined }));
    const result = await call();
    setPending((all) => ({ ...all, [row]: false }));
    setAnswers((all) => ({ ...all, [row]: answerOf(result, done) }));
    setAsking((current) => (current?.row === row ? null : current));
    return result;
  }

  const offline = connected ? undefined : OFFLINE;
  const card = (body: ReactNode) => (
    <div className={styles.panel}>
      <Card title="Market">
        {/* Laid over the empty end of the title's line, so nothing moves when it shows. */}
        <span className={styles.marks}>{!connected && state && <Badge tone="warn">Not live</Badge>}</span>
        {body}
      </Card>
    </div>
  );

  if (!state) {
    return card(
      <div className={styles.body}>
        {spokenLoading}
        {["Trading", "Registration", "Break", "Margin trading", "Market bots", "Halts"].map((title) => (
          <Section key={title} title={title} status={null} />
        ))}
      </div>,
    );
  }

  const halts = state.halts.halts;
  const minutes = toMinutes(minutesText);
  const minutesError = Number.isNaN(minutes) ? BAD_MINUTES : undefined;
  const haltReason = offline ?? (target === null ? NO_TARGET : undefined);
  // After the closing bell the break never ends.
  const closed = state.round?.phase === "ended" ? CLOSED_MESSAGE : undefined;
  const breakReason =
    offline ?? closed ?? (!state.onBreak && !state.tradingOpen ? "A break needs an open market." : undefined);

  const switchRow = (row: "break" | "margin" | "bots", title: string, on: boolean, labels: [string, string]) => {
    const reason = row === "break" ? breakReason : offline;
    const label = labels[on ? 1 : 0];
    const question = asking?.row === row ? asking : null;
    return (
      <Section
        title={title}
        status={
          row === "break"
            ? { text: on ? "On a break" : "Off", warn: on }
            : { text: on ? "On" : "Off" }
        }
        answer={answers[row]}
      >
        {question && "on" in question ? (
          <ConfirmStep
            name={`Confirm ${title.toLowerCase()}`}
            confirmLabel={labels[question.on ? 0 : 1]}
            pending={Boolean(pending[row])}
            disabledReason={reason}
            warn={row === "break"}
            onConfirm={() => void run(row, () => send(`admin:${row}`, { on: question.on }))}
            onCancel={() => setAsking(null)}
          >
            <p>{SWITCH_TEXT[row][`${question.on}`]}</p>
          </ConfirmStep>
        ) : (
          <>
            <Button
              variant="secondary"
              aria-disabled={Boolean(reason)}
              aria-describedby={reason ? reasonIds[row] : undefined}
              onClick={() => !reason && setAsking({ row, on: !on })}
            >
              {label}
            </Button>
            {reason && (
              <p id={reasonIds[row]} className={styles.note}>
                {reason}
              </p>
            )}
          </>
        )}
      </Section>
    );
  };

  const haltQuestion = asking?.row === "halts" ? asking : null;
  const registrationQuestion = asking?.row === "registration" ? asking : null;
  // Opening closes registration for good, so a pause is only for the time before it.
  const registrationPaused = !state.tradingOpen && !state.registrationOpen;

  return card(
    <div className={styles.body} data-live={connected}>
      <Section
        title="Trading"
        status={{ text: state.tradingOpen ? "Open" : "Not open" }}
        answer={answers.open}
      >
        {state.tradingOpen ? (
          <p className={styles.note}>Registration is closed. Opening cannot be undone.</p>
        ) : (
          <>
            <p className={styles.note}>
              Opening starts trading and the market bots, and closes registration. It cannot be undone.
            </p>
            <TypedConfirm
              word={OPEN_WORD}
              label="Open market"
              pending={Boolean(pending.open)}
              disabledReason={offline}
              onConfirm={() => run("open", () => send("admin:open", {}), OPENED)}
            />
          </>
        )}
      </Section>
      <Section
        title="Registration"
        status={
          state.tradingOpen
            ? { text: "Closed" }
            : registrationPaused
              ? { text: "Paused", warn: true }
              : { text: "Open" }
        }
        answer={answers.registration}
      >
        {state.tradingOpen ? (
          <p className={styles.note}>Closed for good when the market opened. It cannot be reopened.</p>
        ) : registrationQuestion ? (
          <ConfirmStep
            name={`Confirm ${registrationQuestion.open ? "resume" : "pause"} registration`}
            confirmLabel={registrationQuestion.open ? "Resume registration" : "Pause registration"}
            pending={Boolean(pending.registration)}
            disabledReason={offline}
            warn={!registrationQuestion.open}
            onConfirm={() => void run("registration", () => send("admin:registration", { open: registrationQuestion.open }))}
            onCancel={() => setAsking(null)}
          >
            <p>{REGISTRATION_TEXT[`${registrationQuestion.open}`]}</p>
          </ConfirmStep>
        ) : (
          <>
            <Button
              variant="secondary"
              aria-disabled={Boolean(offline)}
              aria-describedby={offline ? reasonIds.registration : undefined}
              onClick={() => !offline && setAsking({ row: "registration", open: registrationPaused })}
            >
              {registrationPaused ? "Resume registration" : "Pause registration"}
            </Button>
            {offline && (
              <p id={reasonIds.registration} className={styles.note}>
                {offline}
              </p>
            )}
          </>
        )}
      </Section>
      {switchRow("break", "Break", state.onBreak, ["Start break", "End break"])}
      {switchRow("margin", "Margin trading", state.marginOn, ["Turn margin trading on", "Turn margin trading off"])}
      {switchRow("bots", "Market bots", state.botsOn, ["Turn market bots on", "Turn market bots off"])}
      <Section
        title="Halts"
        status={halts.length > 0 ? { text: `${halts.length} halted`, warn: true } : { text: "None" }}
        answer={answers.halts}
      >
        <HaltList
          halts={halts}
          companies={companies}
          held={offline}
          onResume={(stockId) => !offline && setAsking({ row: "halts", kind: "resume", stockId })}
        />
        {haltQuestion ? (
          <ConfirmStep
            name={`Confirm ${haltQuestion.kind}`}
            confirmLabel={haltQuestion.kind === "halt" ? "Halt" : "Resume"}
            pending={Boolean(pending.halts)}
            disabledReason={offline}
            warn
            onConfirm={() =>
              void run("halts", async () => {
                const { kind, stockId } = haltQuestion;
                const result = await send("admin:halt", {
                  action: kind,
                  ...(stockId === undefined ? {} : { stockId }),
                  ...(kind === "halt" && haltQuestion.minutes !== null ? { minutes: haltQuestion.minutes } : {}),
                });
                if (result.ok && kind === "halt") {
                  setTarget(null);
                  setMinutesText("");
                }
                return result;
              })
            }
            onCancel={() => setAsking(null)}
          >
            <p>
              {haltQuestion.kind === "halt"
                ? haltText(describe(companies, haltQuestion.stockId), haltQuestion.minutes)
                : `Resume ${describe(companies, haltQuestion.stockId)}.`}
            </p>
          </ConfirmStep>
        ) : (
          <form
            className={styles.haltForm}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (haltReason || minutesError || target === null) return;
              setAsking({ row: "halts", kind: "halt", stockId: target === "all" ? undefined : target, minutes });
            }}
          >
            <div role="group" aria-label="Company to halt" className={styles.targets}>
              <Button type="button" variant="secondary" aria-pressed={target === "all"} onClick={() => setTarget("all")}>
                All companies
              </Button>
              {companies?.map(({ id, symbol, name }) => (
                <Button
                  key={id}
                  type="button"
                  variant="secondary"
                  title={name}
                  aria-pressed={target === id}
                  onClick={() => setTarget(id)}
                >
                  {symbol}
                </Button>
              ))}
            </div>
            {!companies && <p className={styles.note}>Single companies appear once the companies load.</p>}
            <TextField
              id={minutesId}
              label="Minutes"
              inputMode="numeric"
              autoComplete="off"
              value={minutesText}
              onChange={(event) => setMinutesText(event.target.value)}
              hint={`From 1 to ${MANUAL_HALT_MAX_MINUTES}. Leave it empty to halt until resumed.`}
              error={minutesError}
            />
            <Button
              type="submit"
              variant="secondary"
              aria-disabled={Boolean(haltReason || minutesError)}
              aria-describedby={haltReason ? reasonIds.halt : undefined}
            >
              Review halt
            </Button>
            {haltReason && (
              <p id={reasonIds.halt} className={styles.note}>
                {haltReason}
              </p>
            )}
          </form>
        )}
      </Section>
    </div>,
  );
}

import { useId, useState, type FormEvent } from "react";
import {
  BORROW_CLOSED,
  captainOnlyMessage,
  CLOSED_MESSAGE,
  MAINTENANCE_RATIO,
  RISK_WARN_RATIO,
  type BankResult,
  type GroupState,
  type PortfolioSnapshot,
} from "@trade-rush/shared";
import { Badge, Button, Card, TextField, placeholder, spokenLoading } from "@trade-rush/ui";
import { formatMoney, formatRatio } from "../../lib/format";
import styles from "./BankCard.module.css";

export interface BankCardProps {
  /** Null while loading. */
  portfolio: PortfolioSnapshot | null;
  connected: boolean;
  /** Your group: only its captain borrows and repays, break or not. Absent counts as alone. */
  group?: GroupState;
  /** The server's refusal of a loan while the round keeps loans locked. */
  lockedReason?: string;
  /** The closing bell has rung: nothing is borrowed or repaid any more. */
  closed?: boolean;
  onBorrow: (amount: number) => Promise<BankResult>;
  onRepay: (amount: number) => Promise<BankResult>;
}

type Action = "borrow" | "repay";

const OFFLINE = "You are offline. Borrowing and repaying are paused until you reconnect.";
const NO_AMOUNT = "Enter an amount.";
const BAD_AMOUNT = "Enter an amount above ₹0, with at most two decimals.";
const DONE: Record<Action, string> = { borrow: "Borrowed", repay: "Repaid" };

/** NaN unless the text is an amount in whole paise above nothing. */
function toAmount(text: string): number {
  const amount = /^\d*\.?\d{0,2}$/.test(text) ? Number(text) : NaN;
  return amount > 0 ? amount : NaN;
}

function Figures({ portfolio }: { portfolio: PortfolioSnapshot | null }) {
  const risk = portfolio?.risk;
  const show = (amount: number | undefined) =>
    amount === undefined ? placeholder : <span data-figure>{formatMoney(amount)}</span>;
  const ratio = risk?.ratio;
  const near = ratio != null && ratio <= RISK_WARN_RATIO;
  // Closed and owing nothing: what can be borrowed is no figure to speak of.
  const borrowing = !risk || risk.marginOn;

  return (
    <dl className={styles.figures}>
      <div>
        <dt>Loan</dt>
        <dd>{show(portfolio?.debt)}</dd>
      </div>
      <div>
        <dt>Loan limit</dt>
        <dd>{show(risk?.loanLimit)}</dd>
      </div>
      {borrowing && (
        <div>
          <dt>You can borrow</dt>
          <dd>{show(risk?.borrowable)}</dd>
        </div>
      )}
      <div>
        <dt>Margin ratio</dt>
        <dd>
          {ratio === undefined ? (
            placeholder
          ) : ratio === null ? (
            <span className={styles.none}>No loan or short</span>
          ) : (
            <span data-figure data-tone={near ? "warn" : undefined}>
              {formatRatio(ratio)}
            </span>
          )}
          {ratio !== undefined && (
            <span className={styles.caption}>Call below {formatRatio(MAINTENANCE_RATIO)}</span>
          )}
        </dd>
      </div>
    </dl>
  );
}

interface FormProps {
  portfolio: PortfolioSnapshot;
  connected: boolean;
  group?: GroupState;
  lockedReason?: string;
  closed?: boolean;
  onBorrow: BankCardProps["onBorrow"];
  onRepay: BankCardProps["onRepay"];
}

function LoanForm({ portfolio, connected, group, lockedReason, closed, onBorrow, onRepay }: FormProps) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Action | null>(null);
  const [answer, setAnswer] = useState<{ ok: boolean; text: string } | null>(null);
  const amountId = useId();
  const borrowId = useId();
  const repayId = useId();

  const typed = text.trim();
  const amount = toAmount(typed);
  const fieldError = typed && Number.isNaN(amount) ? BAD_AMOUNT : undefined;
  const amountReason = !typed ? NO_AMOUNT : undefined;
  const { marginOn, borrowable } = portfolio.risk;

  const notCaptain = group && !group.isCaptain ? captainOnlyMessage(group.captain) : undefined;
  const borrowReason = !connected
    ? OFFLINE
    : closed
      ? CLOSED_MESSAGE
      : notCaptain
      ? notCaptain
      : lockedReason
      ? lockedReason
      : borrowable < 0.01
      ? "You have borrowed up to your limit."
      : amountReason;
  const repayReason = !connected
    ? OFFLINE
    : closed
      ? CLOSED_MESSAGE
      : notCaptain
      ? notCaptain
      : portfolio.debt <= 0
      ? "You have no loan to repay."
      : amountReason;
  // One line per different reason: the two buttons often share one.
  const reasons = [...new Set([marginOn ? borrowReason : undefined, repayReason])].filter(
    (reason): reason is string => Boolean(reason),
  );
  const reasonId = (reason: string) => (reason === repayReason ? repayId : borrowId);
  const describe = (reason: string | undefined) =>
    [reason && reasonId(reason), fieldError && `${amountId}-error`].filter(Boolean).join(" ") ||
    undefined;

  async function run(action: Action) {
    if (pending || Number.isNaN(amount)) return;
    setPending(action);
    setAnswer(null);
    const result = await (action === "borrow" ? onBorrow : onRepay)(amount);
    setPending(null);
    if (result.ok) {
      setText("");
      setAnswer({ ok: true, text: `${DONE[action]} ${formatMoney(result.amount)}.` });
    } else {
      setAnswer({ ok: false, text: result.error });
    }
  }

  // Held rather than disabled, so a button that has just been used keeps the focus.
  const button = (action: Action, label: string, reason: string | undefined) => (
    <Button
      type="button"
      variant="secondary"
      pending={pending === action}
      aria-disabled={Boolean(reason || fieldError) || (pending !== null && pending !== action)}
      aria-describedby={describe(reason)}
      onClick={() => void run(action)}
    >
      {label}
    </Button>
  );

  return (
    <form
      className={styles.form}
      onSubmit={(event: FormEvent) => event.preventDefault()}
      noValidate
    >
      <TextField
        id={amountId}
        label="Amount"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setAnswer(null);
        }}
        error={fieldError}
      />
      <div className={styles.actions} data-single={!marginOn || undefined}>
        {marginOn && button("borrow", "Borrow", borrowReason)}
        {button("repay", "Repay", repayReason)}
      </div>
      {reasons.map((reason) => (
        <p key={reason} id={reasonId(reason)} className={styles.note}>
          {reason}
        </p>
      ))}
      {/* Always here, so what it comes to say is read out. */}
      <p role="status" className={styles.answer} data-ok={answer?.ok}>
        {answer?.text}
      </p>
    </form>
  );
}

export function BankCard({
  portfolio,
  connected,
  group,
  lockedReason,
  closed,
  onBorrow,
  onRepay,
}: BankCardProps) {
  const risk = portfolio?.risk;
  const near = risk?.ratio != null && risk.ratio <= RISK_WARN_RATIO;

  return (
    <div className={styles.panel}>
      <Card title="Bank">
        {/* Laid over the empty end of the title's line, so nothing moves when they show. */}
        <span className={styles.marks}>
          {risk?.inCall ? (
            <Badge tone="warn">Margin call</Badge>
          ) : (
            near && <Badge tone="warn">Close to a margin call</Badge>
          )}
          {!connected && portfolio && <Badge tone="warn">Not live</Badge>}
        </span>
        {!portfolio && spokenLoading}
        <div className={styles.body} data-live={connected}>
          {/* Once closed, a loan's form gives the reason itself. */}
          {risk && !risk.marginOn && !(closed && portfolio.debt > 0) && (
            <p className={styles.closed}>{closed ? CLOSED_MESSAGE : (lockedReason ?? BORROW_CLOSED)}</p>
          )}
          {(!risk || risk.marginOn || portfolio.debt > 0 || risk.ratio !== null) && (
            <Figures portfolio={portfolio} />
          )}
          {portfolio && (risk!.marginOn || portfolio.debt > 0) && (
            <LoanForm
              portfolio={portfolio}
              connected={connected}
              group={group}
              lockedReason={lockedReason}
              closed={closed}
              onBorrow={onBorrow}
              onRepay={onRepay}
            />
          )}
        </div>
      </Card>
    </div>
  );
}

import { useId, useState, type FormEvent } from "react";
import {
  FEED_BODY_MAX,
  FEED_HEADLINE_MAX,
  type Company,
  type DividendPreview,
  type FeedType,
} from "@trade-rush/shared";
import { Button, Card, TextField, spokenLoading } from "@trade-rush/ui";
import { formatMoney, formatShares } from "../../lib/format";
import { AnswerLine } from "../MarketControls/AnswerLine";
import { ConfirmStep } from "../MarketControls/ConfirmStep";
import type { OrganizerSend } from "../MarketControls/MarketControls";
import { OFFLINE, answerOf, type Answer } from "../MarketControls/answer";
import { FEED_LABELS } from "../NewsFeed/NewsFeed";
import { TypedConfirm } from "../TypedConfirm/TypedConfirm";
import styles from "./FeedComposer.module.css";

export interface FeedComposerProps {
  /** Null while loading. */
  companies: Company[] | null;
  /** Why the companies could not be loaded, or null. */
  error: string | null;
  connected: boolean;
  onRetry: () => void;
  send: OrganizerSend;
  /** Why a kind of post is locked in this session. News is never locked. */
  locks?: Partial<Record<Kind, string>>;
}

type Kind = Exclude<FeedType, "market">;
type Call = "post" | "preview" | "pay";

const KINDS: { value: Kind; explain: string }[] = [
  { value: "news", explain: "Shown on every screen as news." },
  { value: "rumour", explain: `Shown on every screen as “${FEED_LABELS.rumour}”.` },
  { value: "dividend", explain: "Pays every holder cash per share. Short sellers pay it." },
];
const NO_HEADLINE = "Write a headline.";
const NO_COMPANY = "Choose a company.";
const NO_AMOUNT = "Enter an amount per share.";
const BAD_AMOUNT = "Enter an amount above ₹0, with at most two decimals.";

/** NaN unless the text is an amount above ₹0 in whole paise. */
export function toPerShare(text: string): number {
  const typed = text.trim();
  const amount = /^\d*\.?\d{0,2}$/.test(typed) ? Number(typed) : NaN;
  return amount > 0 ? amount : NaN;
}

/** What is wrong with a post before it is sent, or undefined. */
export function postProblem(headline: string, body: string): string | undefined {
  const length = headline.trim().length;
  if (length === 0) return NO_HEADLINE;
  if (length > FEED_HEADLINE_MAX) return `Write a headline of 1 to ${FEED_HEADLINE_MAX} characters.`;
  if (body.trim().length > FEED_BODY_MAX) return `Keep the details to ${FEED_BODY_MAX} characters.`;
  return undefined;
}

const NAMES: Record<Kind, string> = { news: "News", rumour: "Rumour", dividend: "Dividend" };

/** News, rumours and dividends. A post is shown before it is sent; a dividend is previewed, then paid behind its symbol. */
export function FeedComposer({ companies, error, connected, onRetry, send, locks }: FeedComposerProps) {
  const [kind, setKind] = useState<Kind>("news");
  const [stockId, setStockId] = useState<string | null>(null);
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [amountText, setAmountText] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [preview, setPreview] = useState<{ company: Company; perShare: number; figures: DividendPreview } | null>(null);
  const [pending, setPending] = useState<Call | null>(null);
  const [answer, setAnswer] = useState<Answer>();
  const reasonId = useId();

  if (!companies) {
    return (
      <Card title="Feed">
        {error ? (
          <div className={styles.body}>
            <p role="alert" className={styles.error}>
              {error}
            </p>
            <Button variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : (
          <>
            {spokenLoading}
            <p className={styles.note} aria-hidden="true">
              Loading the companies.
            </p>
          </>
        )}
      </Card>
    );
  }

  const company = companies.find(({ id }) => id === stockId);
  const perShare = toPerShare(amountText);
  const amountError = amountText.trim() && Number.isNaN(perShare) ? BAD_AMOUNT : undefined;
  const problem = postProblem(headline, body);
  const offline = connected ? undefined : OFFLINE;
  const reason =
    offline ??
    locks?.[kind] ??
    (kind === "dividend"
      ? !company
        ? NO_COMPANY
        : !amountText.trim()
          ? NO_AMOUNT
          : undefined
      : problem === NO_HEADLINE
        ? NO_HEADLINE
        : undefined);
  const fieldProblem = kind !== "dividend" && problem !== NO_HEADLINE ? problem : undefined;

  async function call(which: Call, run: () => ReturnType<OrganizerSend>) {
    if (pending) return;
    setPending(which);
    setAnswer(undefined);
    const result = await run();
    setPending(null);
    return result;
  }

  async function post() {
    const sent = headline.trim();
    const result = await call("post", () =>
      send(`admin:${kind as "news" | "rumour"}`, {
        ...(company ? { stockId: company.id } : {}),
        headline: sent,
        ...(body.trim() ? { body: body.trim() } : {}),
      }),
    );
    if (!result) return;
    setReviewing(false);
    setAnswer(answerOf(result, `Posted ${kind}: “${sent}”`));
    if (result.ok) {
      setHeadline("");
      setBody("");
      setStockId(null);
    }
  }

  async function previewDividend(event: FormEvent) {
    event.preventDefault();
    if (reason || amountError || !company) return;
    const result = await call("preview", () => send("admin:dividend", { stockId: company.id, perShare, preview: true }));
    if (!result) return;
    if (result.ok && "preview" in result) setPreview({ company, perShare, figures: result.preview });
    else setAnswer(answerOf(result));
  }

  async function pay() {
    if (!preview) return;
    const { company: paid, perShare: amount, figures } = preview;
    const result = await call("pay", () => send("admin:dividend", { stockId: paid.id, perShare: amount }));
    if (!result) return;
    // Paid, refused or lost alike, the preview goes: a second payment needs a fresh one, never a resend.
    setPreview(null);
    setAnswer(
      answerOf(
        result,
        `Paid ${formatMoney(amount)} per share to ${figures.holders} holders (${formatMoney(figures.total)}).`,
      ),
    );
    if (result.ok) setAmountText("");
  }

  const choose = (next: Kind) => {
    setKind(next);
    setReviewing(false);
    setPreview(null);
  };
  const pick = (id: string | null) => {
    setStockId(id);
    setPreview(null);
  };

  return (
    <Card title="Feed">
      <div className={styles.body}>
        <div role="group" aria-label="What to post" className={styles.kinds}>
          {KINDS.map(({ value }) => (
            <Button key={value} type="button" variant="secondary" aria-pressed={kind === value} onClick={() => choose(value)}>
              {NAMES[value]}
            </Button>
          ))}
        </div>
        <p className={styles.note}>{KINDS.find(({ value }) => value === kind)!.explain}</p>
        <div role="group" aria-label="Company" className={styles.companies}>
          {kind !== "dividend" && (
            <Button type="button" variant="secondary" aria-pressed={stockId === null} onClick={() => pick(null)}>
              No company
            </Button>
          )}
          {companies.map(({ id, symbol, name }) => (
            <Button
              key={id}
              type="button"
              variant="secondary"
              title={name}
              aria-pressed={stockId === id}
              onClick={() => pick(id)}
            >
              {symbol}
            </Button>
          ))}
        </div>
        {kind === "dividend" ? (
          <>
            <form className={styles.form} onSubmit={previewDividend} noValidate>
              <TextField
                label="Amount per share (₹)"
                inputMode="decimal"
                autoComplete="off"
                value={amountText}
                onChange={(event) => {
                  setAmountText(event.target.value);
                  setPreview(null);
                }}
                error={amountError}
              />
              {!preview && (
                <Button
                  type="submit"
                  variant="primary"
                  pending={pending === "preview"}
                  aria-disabled={Boolean(reason || amountError)}
                  aria-describedby={reason ? reasonId : undefined}
                >
                  Preview dividend
                </Button>
              )}
            </form>
            {preview && (
              <div className={styles.preview} role="group" aria-label="Dividend preview">
                <dl className={styles.figures}>
                  <div>
                    <dt>Company</dt>
                    <dd>{preview.company.symbol}</dd>
                  </div>
                  <div>
                    <dt>Per share</dt>
                    <dd>{formatMoney(preview.perShare)}</dd>
                  </div>
                  <div>
                    <dt>Holders</dt>
                    <dd>{preview.figures.holders}</dd>
                  </div>
                  <div>
                    <dt>Shares</dt>
                    <dd>{formatShares(preview.figures.shares)}</dd>
                  </div>
                  <div>
                    <dt>Total paid</dt>
                    <dd>{formatMoney(preview.figures.total)}</dd>
                  </div>
                  {preview.figures.shorts > 0 && (
                    <div>
                      <dt>Shorts</dt>
                      <dd>
                        {preview.figures.shorts}, charged {formatMoney(preview.figures.charged)}
                      </dd>
                    </div>
                  )}
                </dl>
                <p className={styles.warning}>This pays real simulated cash and cannot be undone.</p>
                <TypedConfirm
                  word={preview.company.symbol}
                  label="Pay dividend"
                  pending={pending === "pay"}
                  disabledReason={offline}
                  onConfirm={pay}
                />
                <Button variant="secondary" aria-disabled={pending === "pay"} onClick={() => setPreview(null)}>
                  Cancel
                </Button>
              </div>
            )}
          </>
        ) : reviewing ? (
          <ConfirmStep
            name={`Confirm ${kind}`}
            confirmLabel={`Post ${kind}`}
            cancelLabel="Keep editing"
            pending={pending === "post"}
            disabledReason={offline}
            onConfirm={() => void post()}
            onCancel={() => setReviewing(false)}
          >
            <dl className={styles.summary}>
              <dt>Type</dt>
              <dd>{NAMES[kind]}</dd>
              <dt>Company</dt>
              <dd>{company ? `${company.symbol} (${company.name})` : "None"}</dd>
              <dt>Headline</dt>
              <dd>{headline.trim()}</dd>
              {body.trim() && (
                <>
                  <dt>Details</dt>
                  <dd>{body.trim()}</dd>
                </>
              )}
            </dl>
          </ConfirmStep>
        ) : (
          <form
            className={styles.form}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (!reason && !fieldProblem) setReviewing(true);
            }}
          >
            <TextField
              label="Headline"
              autoComplete="off"
              value={headline}
              onChange={(event) => setHeadline(event.target.value)}
              hint={`${headline.trim().length} of ${FEED_HEADLINE_MAX} characters.`}
              error={fieldProblem?.includes("headline") ? fieldProblem : undefined}
            />
            <TextField
              label="Details"
              autoComplete="off"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              hint={`Optional. Up to ${FEED_BODY_MAX} characters.`}
              error={fieldProblem?.includes("details") ? fieldProblem : undefined}
            />
            <Button
              type="submit"
              variant="primary"
              aria-disabled={Boolean(reason || fieldProblem)}
              aria-describedby={reason ? reasonId : undefined}
            >
              Review {kind}
            </Button>
          </form>
        )}
        {reason && !preview && !reviewing && (
          <p id={reasonId} className={styles.note}>
            {reason}
          </p>
        )}
        <AnswerLine answer={answer} />
      </div>
    </Card>
  );
}
